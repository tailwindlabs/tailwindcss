import {
  compile,
  env,
  Features,
  Instrumentation,
  normalizePath,
  optimize,
  toSourceMap,
} from '@tailwindcss/node'
import { clearRequireCache } from '@tailwindcss/node/require-cache'
import { Scanner } from '@tailwindcss/oxide'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Environment, InternalResolveOptions, Plugin, ResolvedConfig } from 'vite'
import * as vite from 'vite'

const DEBUG = env.DEBUG
const SPECIAL_QUERY_RE = /[?&](?:worker|sharedworker|raw|url)\b/
const COMMON_JS_PROXY_RE = /\?commonjs-proxy/
const INLINE_STYLE_ID_RE = /[?&]index=\d+\.css$/

export type PluginOptions = {
  /**
   * Optimize and minify the output CSS.
   */
  optimize?: boolean | { minify?: boolean }
}

function createCustomResolver(
  resolvers: ((id: string, importer: string) => Promise<string | undefined>)[],
  filter = (_path: string) => true,
) {
  return async (id: string, base: string) => {
    // The resolver expects an `importer` file. We don't really know where the
    // current `id` was imported from, but Vite will essentially do a
    // `path.dirname(importer)` so it doesn't really matter.
    //
    // It does matter that this is a file, otherwise we would go up a directory,
    // which means that we would be resolving files from a parent folder first,
    // instead of the current folder we are in.
    let importer = path.resolve(base, '__placeholder__.ts')

    for (let resolver of resolvers) {
      let resolved = await resolver(id, importer)

      // If we didn't resolve, we don't have to bail immediately, but we can try
      // the next resolver
      if (!resolved) continue

      if (resolved === id) continue

      // Looks like a relative file, let's resolve it to an absolute path
      if (resolved[0] === '.') resolved = path.resolve(base, resolved)

      // Must adhere to additional filters (e.g.: must be a .css file)
      if (!filter(resolved)) continue

      // If it's not an absolute path, then we don't really know how to read
      // the file from disk.
      if (!path.isAbsolute(resolved)) continue

      return resolved
    }
  }
}

function getResolvedOutputDirectories(config: ResolvedConfig) {
  let defaultOutputDirectory = path.resolve(config.root, config.build.outDir)
  let outputOptions = config.build.rollupOptions.output

  let candidates = new Set<string>()
  if (outputOptions) {
    for (let output of Array.isArray(outputOptions) ? outputOptions : [outputOptions]) {
      // Vite passes `output.dir` to Rollup (or Rolldown) as-is, which resolves
      // it against the working directory, not the root
      candidates.add(output.dir ? path.resolve(output.dir) : defaultOutputDirectory)
    }
  } else {
    candidates.add(defaultOutputDirectory)
  }

  // Only keep directories that are inside of the root
  let directories: string[] = []
  for (let directory of candidates) {
    let relative = path.relative(config.root, directory)
    if (
      relative !== '' &&
      relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative)
    ) {
      directories.push(directory)
    }
  }

  return directories
}

function isInsideDirectory(file: string, directory: string) {
  let relative = path.relative(directory, file)
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
}

// The path of a source up to its first glob segment, e.g. `/project/assets`
// for `../assets/**/*.html`
function getStaticSourcePath(source: { base: string; pattern: string }) {
  let segments: string[] = []
  for (let segment of source.pattern.split('/')) {
    if (/[*?[{]/.test(segment)) break
    segments.push(segment)
  }

  return path.resolve(source.base, segments.join('/'))
}

export default function tailwindcss(opts: PluginOptions = {}): Plugin[] {
  let config: ResolvedConfig | null = null
  let rootsByEnv = new DefaultMap<string, Map<string, Root>>((env: string) => new Map())
  let scannedCandidates = new Map<string, string[]>()
  let builtEnvironments = new Set<string>()

  // Cache of generated CSS per (id, content, options) within a single build,
  // shared across environments. In multi-environment builds (e.g. SvelteKit
  // SSR + client) Vite transforms the same CSS files once per environment
  // with identical inputs, so a later environment can reuse the result of
  // the first instead of compiling and optimizing the same CSS again.
  //
  // Only used for non-watch builds: in watch mode files can change between
  // rebuilds and `Root.generate` must re-check mtimes on every transform.
  let generatedBuildCache = new Map<string, { code: string; map: string | { mappings: string } }>()

  let isSSR = false
  let shouldOptimize = true
  let minify = true

  function createRoot(env: Environment | null, id: string) {
    type ResolveFn = (id: string, base: string) => Promise<string | false | undefined>

    let resolvedConfig = env?.config ?? config!
    let customCssResolver: ResolveFn
    let customJsResolver: ResolveFn

    if (!env) {
      // Older, pre-environment Vite API
      // TODO: Can we drop this??
      let cssResolver = config!.createResolver({
        ...config!.resolve,
        extensions: ['.css'],
        mainFields: ['style'],
        conditions: ['style', 'development|production'],
        tryIndex: false,
        preferRelative: true,
      })

      let jsResolver = config!.createResolver(config!.resolve)

      customCssResolver = createCustomResolver(
        [
          (id, importer) => cssResolver(id, importer, true, isSSR),
          (id, importer) => cssResolver(id, importer, false, isSSR),
        ],
        (path) => path.endsWith('.css'),
      )
      customJsResolver = createCustomResolver(
        [
          (id, importer) => jsResolver(id, importer, true, isSSR),
          (id, importer) => jsResolver(id, importer, false, isSSR),
        ],
        (path) => !path.endsWith('.css'),
      )
    } else {
      type ResolveIdFn = (
        environment: Environment,
        id: string,
        importer?: string,
        aliasOnly?: boolean,
      ) => Promise<string | undefined>

      // There are cases where Environment API is available,
      // but `createResolver` is still overridden (for example astro v5)
      //
      // Copied as-is from vite, because this function is not a part of public API
      //
      // TODO: Remove this function and pre-environment code when Vite < 7 is no longer supported
      function createBackCompatIdResolver(
        config: ResolvedConfig,
        options?: Partial<InternalResolveOptions>,
      ): ResolveIdFn {
        const compatResolve = config.createResolver(options)
        let resolve: ResolveIdFn
        return async (environment, id, importer, aliasOnly) => {
          if (environment.name === 'client' || environment.name === 'ssr') {
            return compatResolve(id, importer, aliasOnly, environment.name === 'ssr')
          }
          resolve ??= vite.createIdResolver(config, options)
          return resolve(environment, id, importer, aliasOnly)
        }
      }

      // Newer Vite versions
      let cssResolver = createBackCompatIdResolver(env.config, {
        ...env.config.resolve,
        extensions: ['.css'],
        mainFields: ['style'],
        conditions: ['style', 'development|production'],
        tryIndex: false,
        preferRelative: true,
      })

      let jsResolver = createBackCompatIdResolver(env.config, env.config.resolve)

      customCssResolver = createCustomResolver(
        [
          (id, importer) => cssResolver(env, id, importer, true),
          (id, importer) => cssResolver(env, id, importer, false),
        ],
        (path) => path.endsWith('.css'),
      )
      customJsResolver = createCustomResolver(
        [
          (id, importer) => jsResolver(env, id, importer, true),
          (id, importer) => jsResolver(env, id, importer, false),
        ],
        (path) => !path.endsWith('.css'),
      )
    }

    return new Root(
      id,
      resolvedConfig.root,
      resolvedConfig.command === 'build' && resolvedConfig.build.watch && resolvedConfig.build.write
        ? getResolvedOutputDirectories(resolvedConfig)
        : [],
      // Currently, Vite only supports CSS source maps in development and they
      // are off by default. Check to see if we need them or not.
      config?.css.devSourcemap ?? false,
      customCssResolver,
      customJsResolver,
    )
  }

  return [
    {
      // Step 1: Scan source files for candidates
      name: '@tailwindcss/vite:scan',
      enforce: 'pre',

      async configResolved(_config) {
        config = _config
        scannedCandidates = new Map()
        builtEnvironments = new Set()
        isSSR = config.build.ssr !== false && config.build.ssr !== undefined

        // By default we optimize CSS during the build phase but if the user
        // provides explicit options we'll use those instead
        if (opts.optimize !== undefined) {
          shouldOptimize = opts.optimize !== false
        }

        // Minification is also performed when optimizing as long as it's also
        // enabled in Vite
        minify = shouldOptimize && config.build.cssMinify !== false

        // But again, the user can override that choice explicitly
        if (typeof opts.optimize === 'object') {
          minify = opts.optimize.minify !== false
        }
      },
    },

    {
      // Step 2 (serve mode): Generate CSS
      name: '@tailwindcss/vite:generate:serve',
      apply: 'serve',
      enforce: 'pre',
      transform: {
        filter: {
          id: {
            exclude: [/\/\.vite\//, SPECIAL_QUERY_RE, COMMON_JS_PROXY_RE],
            include: [/\.css(?:\?.*)?$/, /&lang\.css/, INLINE_STYLE_ID_RE],
          },
        },
        async handler(src, id) {
          if (!isPotentialCssRootFile(id)) return

          using I = new Instrumentation()
          DEBUG && I.start('[@tailwindcss/vite] Generate CSS (serve)')

          let roots = rootsByEnv.get(this.environment?.name ?? 'default')
          let root = roots.get(id)
          if (!root) {
            root ??= createRoot(this.environment ?? null, id)
            roots.set(id, root)
          }

          let result = await root.generate(src, (file) => this.addWatchFile(file), I)
          if (!result) {
            roots.delete(id)
            return
          }

          DEBUG && I.end('[@tailwindcss/vite] Generate CSS (serve)')

          // Without CSS source maps, return empty mappings instead of no map.
          // Rolldown, which also bundles in dev with `experimental.bundledDev`,
          // reads a missing map as broken and warns with `SOURCEMAP_BROKEN`.
          return {
            code: result.code,
            map: result.map ?? { mappings: '' },
          }
        },
      },
    },

    {
      // Step 2 (full build): Generate CSS
      name: '@tailwindcss/vite:generate:build',
      apply: 'build',
      enforce: 'pre',
      buildStart() {
        // The environments of a build share their scans, so the same sources are only
        // scanned once. This also keeps their CSS the same when a later environment
        // would otherwise scan the output of an earlier one.
        //
        // Files may have changed when an environment builds again (e.g. a reused
        // builder), so we start over. A reused builder that builds an environment for
        // the first time after files changed still uses the earlier scans.
        let env = this.environment?.name ?? 'default'
        if (builtEnvironments.has(env)) {
          builtEnvironments.clear()
          scannedCandidates.clear()
          generatedBuildCache.clear()
        }
        if (builtEnvironments.size === 0) {
          // First environment of a (possibly new) build in a reused plugin
          // instance — drop cached results from any previous build.
          generatedBuildCache.clear()
        }
        builtEnvironments.add(env)
      },
      transform: {
        filter: {
          id: {
            exclude: [/\/\.vite\//, SPECIAL_QUERY_RE, COMMON_JS_PROXY_RE],
            include: [/\.css(?:\?.*)?$/, /&lang\.css/, INLINE_STYLE_ID_RE],
          },
        },
        async handler(src, id) {
          if (!isPotentialCssRootFile(id)) return

          using I = new Instrumentation()
          DEBUG && I.start('[@tailwindcss/vite] Generate CSS (build)')

          // Workers built during a watched build aren't in watch mode themselves
          let watching = this.meta.watchMode || !!config!.build.watch

          // In a multi-environment build the same CSS file is transformed once
          // per environment with identical inputs. Reuse the result of the
          // first environment instead of compiling and optimizing it again.
          // The key uses the query-stripped path: environments may transform
          // the same file under different queries (e.g. `?transform-only`
          // in a server environment) but the generated CSS is the same.
          // The key includes the optimize/minify options so a different
          // configuration never gets a stale result.
          let cacheKey = watching ? null : [idToPath(id), src, shouldOptimize, minify].join('\0')
          if (cacheKey) {
            let cached = generatedBuildCache.get(cacheKey)
            if (cached) {
              DEBUG && I.end('[@tailwindcss/vite] Generate CSS (build)')
              return { ...cached }
            }
          }

          let roots = rootsByEnv.get(this.environment?.name ?? 'default')
          let root = roots.get(id)
          if (!root) {
            root ??= createRoot(this.environment ?? null, id)
            roots.set(id, root)
          }

          let result = await root.generate(
            src,
            watching ? (file) => this.addWatchFile(file) : null,
            I,
            watching ? null : scannedCandidates,
          )
          if (!result) {
            roots.delete(id)
            return
          }
          DEBUG && I.end('[@tailwindcss/vite] Generate CSS (build)')

          if (shouldOptimize) {
            DEBUG && I.start('[@tailwindcss/vite] Optimize CSS')
            result = optimize(result.code, {
              minify,
              map: result.map,
            })
            DEBUG && I.end('[@tailwindcss/vite] Optimize CSS')
          }

          let output = {
            code: result.code,
            map: result.map ?? { mappings: '' },
          }
          if (cacheKey) generatedBuildCache.set(cacheKey, output)
          return output
        },
      },
      closeBundle() {
        // Rebuilds in watch mode reuse the roots of the previous build. An
        // environment can turn off the watch mode of the config, and workers
        // built during a watched build aren't in watch mode themselves.
        let watch = (this.environment?.config ?? config!).build.watch
        if (this.meta.watchMode || watch) return

        // A finished build doesn't use its roots again, but a long-running
        // process (e.g. Nuxt or Astro) can keep the plugin, and the roots keep
        // their compilers, scanners and the environment of the build alive.
        rootsByEnv.delete(this.environment?.name ?? 'default')
      },
      closeWatcher() {
        rootsByEnv.delete(this.environment?.name ?? 'default')
      },
    },
  ] satisfies Plugin[]
}

function getExtension(id: string) {
  let [filename] = id.split('?', 2)
  return path.extname(filename).slice(1)
}

function isPotentialCssRootFile(id: string) {
  if (id.includes('/.vite/')) return false

  // Don't intercept special static asset resources
  if (SPECIAL_QUERY_RE.test(id)) return false
  if (COMMON_JS_PROXY_RE.test(id)) return false

  let extension = getExtension(id)
  let isCssFile = extension === 'css' || id.includes('&lang.css') || id.match(INLINE_STYLE_ID_RE)

  return isCssFile
}

function idToPath(id: string) {
  return path.resolve(id.replace(/\?.*$/, ''))
}

/**
 * A Map that can generate default values for keys that don't exist.
 * Generated default values are added to the map to avoid recomputation.
 */
class DefaultMap<K, V> extends Map<K, V> {
  constructor(private factory: (key: K, self: DefaultMap<K, V>) => V) {
    super()
  }

  get(key: K): V {
    let value = super.get(key)

    if (value === undefined) {
      value = this.factory(key, this)
      this.set(key, value)
    }

    return value
  }
}

class Root {
  // The lazily-initialized Tailwind compiler components. These are persisted
  // throughout rebuilds but will be re-initialized if the rebuild strategy is
  // set to `full`.
  private compiler?: Awaited<ReturnType<typeof compile>>

  // The lazily-initialized Tailwind scanner.
  private scanner?: Scanner

  // A scanner for the explicit `@source` entries that point inside of an
  // excluded output directory, which the exclusion would otherwise override.
  private explicitScanner?: Scanner

  // List of all candidates that were being returned by the root scanner during
  // the lifetime of the root.
  private candidates: Set<string> = new Set<string>()

  // List of all build dependencies (e.g. imported  stylesheets or plugins) and
  // their last modification timestamp. If no mtime can be found, we need to
  // assume the file has always changed.
  private buildDependencies = new Map<string, number | null>()

  // The input CSS of the last compiler setup. A plugin that runs before
  // Tailwind can change the CSS in memory without a change to a file on disk,
  // so the mtimes of the build dependencies are not sufficient.
  private content: string | null = null

  constructor(
    private id: string,
    private base: string,
    private excludedDirectories: string[],

    private enableSourceMaps: boolean,
    private customCssResolver: (id: string, base: string) => Promise<string | false | undefined>,
    private customJsResolver: (id: string, base: string) => Promise<string | false | undefined>,
  ) {}

  // Generate the CSS for the root file. This can return false if the file is
  // not considered a Tailwind root. When this happened, the root can be GCed.
  public async generate(
    content: string,
    _addWatchFile: ((file: string) => void) | null,
    I: Instrumentation,
    scannedCandidates: Map<string, string[]> | null = null,
  ): Promise<
    | {
        code: string
        map: string | undefined
      }
    | false
  > {
    let inputPath = idToPath(this.id)

    function addWatchFile(file: string) {
      if (!_addWatchFile) {
        return
      }

      // Don't watch the input file since it's already a dependency and causes
      // issues with some setups (e.g. Qwik).
      if (file === inputPath) {
        return
      }

      // Scanning `.svg` file containing a `#` or `?` in the path will
      // crash Vite. We work around this for now by ignoring updates to them.
      //
      // https://github.com/tailwindlabs/tailwindcss/issues/16877
      if (/[#?].*\.svg$/.test(file)) {
        return
      }
      _addWatchFile(file)
    }

    let requiresBuildPromise = this.requiresBuild()
    let inputBase = path.dirname(path.resolve(inputPath))
    let sourcesKey: string | null = null

    if (
      !this.compiler ||
      !this.scanner ||
      this.content !== content ||
      (await requiresBuildPromise)
    ) {
      // Set again once the setup succeeds, so a failed setup is retried
      this.content = null
      clearRequireCache(Array.from(this.buildDependencies.keys()))
      this.buildDependencies.clear()

      await this.addBuildDependency(idToPath(inputPath))

      DEBUG && I.start('Setup compiler')
      let addBuildDependenciesPromises: Promise<void>[] = []
      this.compiler = await compile(content, {
        from: this.enableSourceMaps ? this.id : undefined,
        base: inputBase,
        shouldRewriteUrls: true,
        onDependency: (path) => {
          addWatchFile(path)
          addBuildDependenciesPromises.push(this.addBuildDependency(path))
        },

        customCssResolver: this.customCssResolver,
        customJsResolver: this.customJsResolver,
      })
      await Promise.all(addBuildDependenciesPromises)
      DEBUG && I.end('Setup compiler')

      if (!this.isTailwindRoot()) {
        return false
      }

      DEBUG && I.start('Setup scanner')

      let sources = (() => {
        // Disable auto source detection
        if (this.compiler.root === 'none') {
          return []
        }

        // No root specified, auto-detect based on the `**/*` pattern
        if (this.compiler.root === null) {
          return [{ base: this.base, pattern: '**/*', negated: false }]
        }

        // Use the specified root
        return [{ ...this.compiler.root, negated: false }]
      })().concat(this.compiler.sources)

      for (let directory of this.excludedDirectories) {
        sources.push({ base: directory, pattern: '**/*', negated: true })
      }

      this.scanner = new Scanner({ sources })
      // Keep an explicit `@source` that points inside of an excluded output
      // directory. A broader glob, like `../**/*.html`, still skips the output
      // directories, because matching the build output would loop the watcher.
      let explicitSources: typeof sources = []
      let hasExplicitSources = false
      for (let source of this.compiler.sources) {
        if (source.negated) {
          explicitSources.push(source)
          continue
        }

        let staticPath = getStaticSourcePath(source)
        for (let directory of this.excludedDirectories) {
          if (isInsideDirectory(staticPath, directory)) {
            explicitSources.push(source)
            hasExplicitSources = true
            break
          }
        }
      }
      this.explicitScanner = hasExplicitSources
        ? new Scanner({ sources: explicitSources })
        : undefined
      if (scannedCandidates) sourcesKey = JSON.stringify(sources)
      DEBUG && I.end('Setup scanner')

      this.content = content
    } else {
      for (let buildDependency of this.buildDependencies.keys()) {
        addWatchFile(buildDependency)
      }
    }

    if (!this.isTailwindRoot()) {
      return false
    }

    if (this.compiler.features & Features.Utilities) {
      // This should not be here, but right now the Vite plugin is setup where we
      // setup a new scanner and compiler every time we request the CSS file
      // (regardless whether it actually changed or not).
      DEBUG && I.start('Scan for candidates')
      let candidates = sourcesKey ? scannedCandidates?.get(sourcesKey) : undefined
      if (!candidates) {
        candidates = this.scanner.scan()
        if (sourcesKey) scannedCandidates?.set(sourcesKey, candidates)
      }
      for (let candidate of candidates) {
        this.candidates.add(candidate)
      }
      for (let candidate of this.explicitScanner?.scan() ?? []) {
        this.candidates.add(candidate)
      }
      DEBUG && I.end('Scan for candidates')
    }

    if (this.compiler.features & Features.Utilities) {
      DEBUG && I.start('Register dependency messages')
      if (_addWatchFile) {
        for (let scanner of [this.scanner, this.explicitScanner]) {
          if (!scanner) continue

          // Watch individual files found via custom `@source` paths
          for (let file of scanner.files) {
            addWatchFile(file)
          }

          // Watch globs found via custom `@source` paths
          for (let glob of scanner.globs) {
            if (glob.pattern[0] === '!') continue

            let relative = path.relative(this.base, glob.base)
            if (relative[0] !== '.') {
              relative = './' + relative
            }
            // Ensure relative is a posix style path since we will merge it with the
            // glob.
            relative = normalizePath(relative)

            addWatchFile(path.posix.join(relative, glob.pattern))
          }
        }
      }

      let root = this.compiler.root

      if (root !== 'none' && root !== null) {
        let basePath = normalizePath(path.resolve(root.base, root.pattern))

        let isDir = await fs.stat(basePath).then(
          (stats) => stats.isDirectory(),
          () => false,
        )

        // A `source(…)` with only files (e.g. `{a.html,b.html}`) has no globs, so it's not checked
        if (!isDir && this.scanner.globs.some((glob) => glob.pattern[0] !== '!')) {
          throw new Error(
            `The path given to \`source(…)\` must be a directory but got \`source(${basePath})\` instead.`,
          )
        }
      }
      DEBUG && I.end('Register dependency messages')
    }

    DEBUG && I.start('Build CSS')
    let code = this.compiler.build([...this.candidates])
    DEBUG && I.end('Build CSS')

    DEBUG && I.start('Build Source Map')
    let map = this.enableSourceMaps ? toSourceMap(this.compiler.buildSourceMap()).raw : undefined
    DEBUG && I.end('Build Source Map')

    return {
      code,
      map,
    }
  }

  private isTailwindRoot() {
    return Boolean(
      this.compiler!.features &
      (Features.AtApply |
        Features.JsPluginCompat |
        Features.ThemeFunction |
        Features.Utilities |
        Features.Variants),
    )
  }

  private async addBuildDependency(path: string) {
    let mtime: number | null = null
    try {
      mtime = (await fs.stat(path)).mtimeMs
    } catch {}
    this.buildDependencies.set(path, mtime)
  }

  private async requiresBuild(): Promise<boolean> {
    for (let [path, mtime] of this.buildDependencies) {
      if (mtime === null) return true
      try {
        let stat = await fs.stat(path)
        if (stat.mtimeMs > mtime) {
          return true
        }
      } catch {
        return true
      }
    }
    return false
  }
}
