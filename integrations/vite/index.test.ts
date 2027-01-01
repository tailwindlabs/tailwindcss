import path from 'node:path'
import { describe } from 'vitest'
import {
  candidate,
  css,
  fetchStyles,
  html,
  js,
  json,
  jsx,
  retryAssertion,
  test,
  ts,
  txt,
  yaml,
} from '../utils'

describe.each(['postcss', 'lightningcss'])('%s', (transformer) => {
  test(
    `production build`,
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline m-2">Hello, world!</div>
          </body>
        `,
        'project-a/tailwind.config.js': js`
          export default {
            content: ['../project-b/src/**/*.js'],
          }
        `,
        'project-a/src/index.css': css`
          @reference 'tailwindcss/theme';
          @import 'tailwindcss/utilities';
          @config '../tailwind.config.js';
          @source '../../project-b/src/**/*.html';
        `,
        'project-b/src/index.html': html`
          <div class="flex" />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, fs, exec, expect }) => {
      await exec('pnpm vite build', { cwd: path.join(root, 'project-a') })

      let files = await fs.glob('project-a/dist/**/*.css')
      expect(files).toHaveLength(1)
      let [filename] = files[0]

      await fs.expectFileToContain(filename, [
        candidate`underline`,
        candidate`m-2`,
        candidate`flex`,
        candidate`content-['project-b/src/index.js']`,
      ])
    },
  )

  test(
    'dev mode',
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline">Hello, world!</div>
          </body>
        `,
        'project-a/about.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="font-bold">Tailwind Labs</div>
          </body>
        `,
        'project-a/tailwind.config.js': js`
          export default {
            content: ['../project-b/src/**/*.js'],
          }
        `,
        'project-a/src/index.css': css`
          @reference 'tailwindcss/theme';
          @import 'tailwindcss/utilities';
          @import './imported.css';
          @config '../tailwind.config.js';
          @source '../../project-b/src/**/*.html';
        `,
        'project-a/src/imported.css': css`
          .imported {
            color: red;
          }
        `,
        'project-b/src/index.html': html`
          <div class="flex" />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, spawn, fs, expect }) => {
      let process = await spawn('pnpm vite dev', {
        cwd: path.join(root, 'project-a'),
      })
      await process.onStdout((m) => m.includes('ready in'))

      let url = ''
      await process.onStdout((m) => {
        let match = /Local:\s*(http.*)\//.exec(m)
        if (match) url = match[1]
        return Boolean(url)
      })

      await retryAssertion(async () => {
        let styles = await fetchStyles(url, '/index.html')
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`font-bold`)
        expect(styles).toContain(candidate`imported`)
      })

      await retryAssertion(async () => {
        // Updates are additive and cause new candidates to be added.
        await fs.write(
          'project-a/index.html',
          html`
            <head>
              <link rel="stylesheet" href="./src/index.css" />
            </head>
            <body>
              <div class="underline m-2">Hello, world!</div>
            </body>
          `,
        )

        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`font-bold`)
        expect(styles).toContain(candidate`imported`)
        expect(styles).toContain(candidate`m-2`)
      })

      await retryAssertion(async () => {
        // Manually added `@source`s are watched and trigger a rebuild
        await fs.write(
          'project-b/src/index.js',
          js`
            const className = "[.changed_&]:content-['project-b/src/index.js']"
            module.exports = { className }
          `,
        )

        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`font-bold`)
        expect(styles).toContain(candidate`imported`)
        expect(styles).toContain(candidate`m-2`)
        expect(styles).toContain(candidate`[.changed_&]:content-['project-b/src/index.js']`)
      })

      await retryAssertion(async () => {
        // After updates to the CSS file, all previous candidates should still be in
        // the generated CSS
        await fs.write(
          'project-a/src/index.css',
          css`
            ${await fs.read('project-a/src/index.css')}

            .red {
              color: red;
            }
          `,
        )

        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`red`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`imported`)
        expect(styles).toContain(candidate`m-2`)
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`[.changed_&]:content-['project-b/src/index.js']`)
        expect(styles).toContain(candidate`font-bold`)
      })

      await retryAssertion(async () => {
        // Trigger a partial rebuild for the next test
        await fs.write(
          'project-a/index.html',
          html`
            <head>
              <link rel="stylesheet" href="./src/index.css" />
            </head>
            <body>
              <div class="m-4">Hello, world!</div>
            </body>
          `,
        )
        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`m-4`)
      })

      await retryAssertion(async () => {
        // Changing an `@imported` CSS file after a partial rebuild also triggers the correct update
        await fs.write(
          'project-a/src/imported.css',
          css`
            .imported-updated {
              color: red;
            }
          `,
        )

        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`red`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`m-2`)
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`[.changed_&]:content-['project-b/src/index.js']`)
        expect(styles).toContain(candidate`font-bold`)
        expect(styles).toContain(candidate`imported-updated`)
      })
    },
  )

  // https://github.com/tailwindlabs/tailwindcss/issues/20346
  test(
    'dev mode + symlinked `@source` files pick up changes to the real file',
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
            - packages/*
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "repro-package": "workspace:*",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline">Hello, world!</div>
          </body>
        `,

        // The `@source` points through the `node_modules` symlink that pnpm
        // creates for the workspace package. Vite's file watcher ignores
        // `node_modules` by default, so the symlinked path can not be watched.
        // The real file (in `packages/repro-package`) has to be watched
        // instead.
        'project-a/src/index.css': css`
          @reference 'tailwindcss/theme';
          @import 'tailwindcss/utilities';
          @source '../node_modules/repro-package/source.html';
        `,
        'packages/repro-package/package.json': json`
          {
            "name": "repro-package",
            "private": true,
            "version": "1.0.0"
          }
        `,
        'packages/repro-package/source.html': html`
          <div class="content-['v1']">
            Hello, world!
          </div>
        `,
      },
    },
    async ({ root, spawn, fs, expect }) => {
      let process = await spawn('pnpm vite dev', {
        cwd: path.join(root, 'project-a'),
      })
      await process.onStdout((m) => m.includes('ready in'))

      let url = ''
      await process.onStdout((m) => {
        let match = /Local:\s*(http.*)\//.exec(m)
        if (match) url = match[1]
        return Boolean(url)
      })

      await retryAssertion(async () => {
        let styles = await fetchStyles(url, '/index.html')
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`content-['v1']`)
      })

      await retryAssertion(async () => {
        // Changes to the real file (behind the symlink) should be picked up
        await fs.write(
          'packages/repro-package/source.html',
          html`
            <div class="content-['v1'] content-['v2']">
              Hello, world!
            </div>
          `,
        )

        let styles = await fetchStyles(url)
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`content-['v1']`)
        expect(styles).toContain(candidate`content-['v2']`)
      })
    },
  )

  test(
    'watch mode',
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline text-primary">Hello, world!</div>
          </body>
        `,
        'project-a/tailwind.config.js': js`
          export default {
            content: ['../project-b/src/**/*.js'],
          }
        `,
        'project-a/src/index.css': css`
          @reference 'tailwindcss/theme';
          @import 'tailwindcss/utilities';
          @import './custom-theme.css';
          @config '../tailwind.config.js';
          @source '../../project-b/src/**/*.html';
        `,
        'project-a/src/custom-theme.css': css`
          /* Will be overwritten later */
          @theme {
            --color-primary: black;
          }
        `,
        'project-b/src/index.html': html`
          <div class="flex" />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, spawn, fs, expect }) => {
      let process = await spawn('pnpm vite build --watch', {
        cwd: path.join(root, 'project-a'),
      })
      await process.onStdout((m) => m.includes('built in'))

      let filename = ''
      await retryAssertion(async () => {
        let files = await fs.glob('project-a/dist/**/*.css')
        expect(files).toHaveLength(1)
        filename = files[0][0]
      })

      await fs.expectFileToContain(filename, [
        candidate`underline`,
        candidate`flex`,
        css`
          .text-primary {
            color: var(--color-primary);
          }
        `,
      ])

      await retryAssertion(async () => {
        await fs.write(
          'project-a/src/custom-theme.css',
          css`
            /* Overriding the primary color */
            @theme {
              --color-primary: red;
            }
          `,
        )

        let files = await fs.glob('project-a/dist/**/*.css')
        expect(files).toHaveLength(1)
        let [, styles] = files[0]

        expect(styles).toContain(css`
          .text-primary {
            color: var(--color-primary);
          }
        `)
      })

      await retryAssertion(async () => {
        // Updates are additive and cause new candidates to be added.
        await fs.write(
          'project-a/index.html',
          html`
            <head>
              <link rel="stylesheet" href="./src/index.css" />
            </head>
            <body>
              <div class="underline m-2">Hello, world!</div>
            </body>
          `,
        )

        let files = await fs.glob('project-a/dist/**/*.css')
        expect(files).toHaveLength(1)
        let [, styles] = files[0]
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`m-2`)
      })

      await retryAssertion(async () => {
        // Manually added `@source`s are watched and trigger a rebuild
        await fs.write(
          'project-b/src/index.js',
          js`
            const className = "[.changed_&]:content-['project-b/src/index.js']"
            module.exports = { className }
          `,
        )

        let files = await fs.glob('project-a/dist/**/*.css')
        expect(files).toHaveLength(1)
        let [, styles] = files[0]
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`m-2`)
        expect(styles).toContain(candidate`[.changed_&]:content-['project-b/src/index.js']`)
      })

      await retryAssertion(async () => {
        // After updates to the CSS file, all previous candidates should still be in
        // the generated CSS
        await fs.write(
          'project-a/src/index.css',
          css`
            ${await fs.read('project-a/src/index.css')}

            .red {
              color: red;
            }
          `,
        )

        let files = await fs.glob('project-a/dist/**/*.css')
        expect(files).toHaveLength(1)
        let [, styles] = files[0]
        expect(styles).toContain(candidate`underline`)
        expect(styles).toContain(candidate`flex`)
        expect(styles).toContain(candidate`m-2`)
        expect(styles).toContain(candidate`[.changed_&]:content-['project-b/src/index.js']`)
        expect(styles).toContain(candidate`red`)
      })
    },
  )

  describe.each([['^6'], ['7.0.8'], ['7.1.12'], ['7.3.1'], ['8.0.0']])(
    'Using Vite %s',
    (version) => {
      test(
        'external source file changes update the CSS',
        {
          fs: {
            'package.json': json`{}`,
            'pnpm-workspace.yaml': yaml`
              #
              packages:
                - project-a
            `,
            'project-a/package.json': json`
            {
              "type": "module",
              "dependencies": {
                "@tailwindcss/vite": "workspace:^",
                "tailwindcss": "workspace:^"
              },
              "devDependencies": {
                ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
                "vite": "${version}"
              }
            }
          `,
            'project-a/vite.config.ts': ts`
              import fs from 'node:fs'
              import path from 'node:path'
              import tailwindcss from '@tailwindcss/vite'
              import { defineConfig } from 'vite'

              export default defineConfig({
                css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
                build: { cssMinify: false },
                plugins: [tailwindcss()],
                logLevel: 'info',
              })
            `,
            'project-a/index.html': html`
              <html>
                <head>
                  <link rel="stylesheet" href="./src/index.css" />
                </head>
                <body>
                  <div id="app"></div>
                  <script type="module" src="./src/main.ts"></script>
                </body>
              </html>
            `,
            'project-a/src/main.ts': jsx`import { classes } from './app'`,
            'project-a/src/app.ts': jsx`export let classes = "content-['project-a/src/app.ts']"`,
            'project-a/src/index.css': css`
              @import 'tailwindcss';
              @source '../../project-b/**/*.php';
            `,
            'project-b/src/index.php': html`
              <div
                class="content-['project-b/src/index.php']"
              ></div>
            `,
          },
        },
        async ({ root, spawn, fs, expect }) => {
          let process = await spawn('pnpm vite dev --debug hmr', {
            cwd: path.join(root, 'project-a'),
          })
          await process.onStdout((m) => m.includes('ready in'))

          let url = ''
          await process.onStdout((m) => {
            let match = /Local:\s*(http.*)\//.exec(m)
            if (match) url = match[1]
            return Boolean(url)
          })

          await retryAssertion(async () => {
            let styles = await fetchStyles(url, '/index.html')
            expect(styles).toContain(candidate`content-['project-b/src/index.php']`)
          })

          // Flush all messages so that we can be sure the next messages are
          // from the file changes we're about to make
          process.flush()

          // Changing an external .php file hot-updates the generated CSS
          {
            // Vite starts to watch the external file while it transforms the
            // CSS, but the watcher only listens a bit later, and it doesn't
            // tell when (on macOS, chokidar first awaits a `stat` and a
            // `realpath`). A change in between is lost, so repeat the change
            // until the CSS has it.
            await retryAssertion(async () => {
              await fs.write(
                'project-b/src/index.php',
                txt`<div class="content-['updated:project-b/src/index.php']"></div>`,
              )

              let styles = await fetchStyles(url, '/index.html')
              expect(styles).toContain(candidate`content-['updated:project-b/src/index.php']`)
            })

            // On Vite < 7.1, Vite itself hard-invalidates watched files that
            // aren't part of the module graph and reloads the page.
            //
            // On newer versions nothing reloads the page: the CSS hot-updates
            // through the regular pipeline because the changed file is a
            // watch dependency of the CSS root.
            //
            // Reloading the page for external template changes is the
            // responsibility of the backend integration (e.g. `laravel-vite-plugin`'s `refresh` option, or `vite-plugin-full-reload`).
            //
            // https://github.com/tailwindlabs/tailwindcss/issues/20411
            if (version === '^6' || version === '7.0.8') {
              await process.onStdout((m) => m.includes('page reload') && m.includes('index.php'))
            } else {
              await process.onStdout((m) => m.includes('hmr update') && m.includes('index.css'))
            }
          }
        },
      )
    },
  )

  // https://github.com/tailwindlabs/tailwindcss/issues/20320
  // https://github.com/tailwindlabs/tailwindcss/issues/19903
  test(
    'editing scanned files that Vite can process as modules does not trigger a full reload',
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': json`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^8"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import fs from 'node:fs'
          import path from 'node:path'
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [
              tailwindcss(),
              {
                // A plugin that processes a custom file type into a JS
                // module, similar to e.g. \`.vue\` or \`.svelte\` files
                name: 'custom-file-type',
                transform(code, id) {
                  if (id.endsWith('.custom')) {
                    return { code: 'export default ' + JSON.stringify(code), map: null }
                  }
                },
              },
              {
                // Log all HMR payloads to a file so the test can assert on
                // them
                name: 'hmr-wiretap',
                configureServer(server) {
                  let logFile = path.resolve('hmr.log')
                  fs.writeFileSync(logFile, '')
                  for (let environment of Object.values(server.environments)) {
                    let send = environment.hot.send.bind(environment.hot)
                    environment.hot.send = (payload) => {
                      fs.appendFileSync(logFile, JSON.stringify(payload) + '\\n')
                      return send(payload)
                    }
                  }
                },
              },
            ],
          })
        `,
        'project-a/index.html': html`
          <html>
            <head>
              <link rel="stylesheet" href="./src/index.css" />
            </head>
            <body>
              <div id="app"></div>
              <script type="module" src="./src/main.ts"></script>
            </body>
          </html>
        `,
        'project-a/src/main.ts': ts`
          import compA from './comp-a.custom'
          import snippet from './snippet.php?raw'
          console.log(compA, snippet)
        `,
        'project-a/src/snippet.php': html`
          <div
            class="content-['src/snippet.php']"
          ></div>
        `,
        'project-a/src/comp-a.custom': html`
          <div
            class="content-['src/comp-a.custom']"
          ></div>
        `,
        'project-a/src/comp-b.custom': html`
          <div
            class="content-['src/comp-b.custom']"
          ></div>
        `,
        'project-a/src/lazy.tsx': jsx`
          export default function Lazy() {
            return <div className="content-['src/lazy.tsx']" />
          }
        `,
        'project-a/src/unimported.css': css`
          .unimported {
            color: red;
          }
        `,
        'project-a/src/index.css': css`
          @import 'tailwindcss';
          @source '../../project-b/**/*.php';
        `,
        'project-b/src/index.php': html`
          <div
            class="content-['project-b/src/index.php']"
          ></div>
        `,
      },
    },
    async ({ root, spawn, fs, expect }) => {
      let process = await spawn('pnpm vite dev', {
        cwd: path.join(root, 'project-a'),
      })
      await process.onStdout((m) => m.includes('ready in'))

      let url = ''
      await process.onStdout((m) => {
        let match = /Local:\s*(http.*)\//.exec(m)
        if (match) url = match[1]
        return Boolean(url)
      })

      await retryAssertion(async () => {
        let styles = await fetchStyles(url, '/index.html')
        expect(styles).toContain(candidate`content-['src/lazy.tsx']`)
        expect(styles).toContain(candidate`content-['src/comp-b.custom']`)
        expect(styles).toContain(candidate`content-['project-b/src/index.php']`)
      })

      // Load `main.ts`, `comp-a.custom`, and `snippet.php?raw` as real
      // modules, like a browser visiting the page would
      await fetch(`${url}/src/main.ts`)
      await fetch(`${url}/src/comp-a.custom?import`)
      await fetch(`${url}/src/snippet.php?raw`)

      // Changing a scanned `.tsx` file that is not part of the module graph
      // (e.g. a lazily-loaded route that hasn't been visited yet) should not
      // trigger a full reload, but new classes should still apply
      //
      // https://github.com/tailwindlabs/tailwindcss/issues/20320
      {
        await fs.write(
          'project-a/src/lazy.tsx',
          jsx`
            export default function Lazy() {
              return <div className="content-['updated:src/lazy.tsx']" />
            }
          `,
        )

        await retryAssertion(async () => {
          let styles = await fetchStyles(url, '/index.html')
          expect(styles).toContain(candidate`content-['updated:src/lazy.tsx']`)
        })
      }

      // The same holds for a custom file type as long as some file of the
      // same type was processed as a module before
      {
        await fs.write(
          'project-a/src/comp-b.custom',
          html`<div class="content-['updated:src/comp-b.custom']"></div>`,
        )

        await retryAssertion(async () => {
          let styles = await fetchStyles(url, '/index.html')
          expect(styles).toContain(candidate`content-['updated:src/comp-b.custom']`)
        })
      }

      // Changing a scanned stylesheet that is not part of the module graph
      // (e.g. a component stylesheet that a framework plugin compiles into
      // the component) should not trigger a full reload either
      //
      // https://github.com/tailwindlabs/tailwindcss/issues/19903
      {
        let updates = (await fs.read('project-a/hmr.log')).split('"type":"update"').length

        await fs.write(
          'project-a/src/unimported.css',
          css`
            .unimported {
              color: blue;
            }
          `,
        )

        // Wait until the change was handled and an update was pushed
        await retryAssertion(async () => {
          let log = await fs.read('project-a/hmr.log')
          expect(log.split('"type":"update"').length).toBeGreaterThan(updates)
        })
      }

      // Changing an external file (e.g. a PHP template) hot-updates the
      // generated CSS but does not trigger a full reload either. Reloading the
      // page for external template changes is the responsibility of the backend
      // integration (e.g. `laravel-vite-plugin`'s `refresh` option, or
      // `vite-plugin-full-reload`).
      //
      // https://github.com/tailwindlabs/tailwindcss/issues/20411
      {
        let updates = (await fs.read('project-a/hmr.log')).split('"type":"update"').length

        await fs.write(
          'project-b/src/index.php',
          html`<div class="content-['updated:project-b/src/index.php']"></div>`,
        )

        await retryAssertion(async () => {
          let log = await fs.read('project-a/hmr.log')
          expect(log.split('"type":"update"').length).toBeGreaterThan(updates)
        })

        let styles = await fetchStyles(url, '/index.html')
        expect(styles).toContain(candidate`content-['updated:project-b/src/index.php']`)
      }
    },
  )

  test(
    `source(none) disables looking at the module graph`,
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline m-2">Hello, world!</div>
          </body>
        `,
        'project-a/src/index.css': css`
          @import 'tailwindcss' source(none);
          @source '../../project-b/src/**/*.html';
        `,
        'project-b/src/index.html': html`
          <div class="flex" />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, fs, exec, expect }) => {
      await exec('pnpm vite build', { cwd: path.join(root, 'project-a') })

      let files = await fs.glob('project-a/dist/**/*.css')
      expect(files).toHaveLength(1)
      let [filename] = files[0]

      // `underline` and `m-2` are only present from files in the module graph
      // which we've explicitly disabled with source(none) so they should not
      // be present
      await fs.expectFileNotToContain(filename, [
        //
        candidate`underline`,
        candidate`m-2`,
      ])

      // The files from `project-b` should be included because there is an
      // explicit `@source` directive for it
      await fs.expectFileToContain(filename, [
        //
        candidate`flex`,
      ])

      // The explicit source directive only covers HTML files, so the JS file
      // should not be included
      await fs.expectFileNotToContain(filename, [
        //
        candidate`content-['project-b/src/index.js']`,
      ])
    },
  )

  test(
    `source("…") filters the module graph`,
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="/src/index.css" />
          </head>
          <body>
            <div class="underline m-2 content-['project-a/index.html']">Hello, world!</div>
            <script type="module" src="/app/index.js"></script>
          </body>
        `,
        'project-a/app/index.js': js`
          const className = "content-['project-a/app/index.js']"
          export default { className }
        `,
        'project-a/src/index.css': css`
          @import 'tailwindcss' source('../app');
          @source '../../project-b/src/**/*.html';
        `,
        'project-b/src/index.html': html`
          <div
            class="content-['project-b/src/index.html']"
          />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, fs, exec, expect }) => {
      await exec('pnpm vite build', { cwd: path.join(root, 'project-a') })

      let files = await fs.glob('project-a/dist/**/*.css')
      expect(files).toHaveLength(1)
      let [filename] = files[0]

      // `underline` and `m-2` are present in files in the module graph but
      // we've filtered the module graph such that we only look in
      // `./app/**/*` so they should not be present
      await fs.expectFileNotToContain(filename, [
        //
        candidate`underline`,
        candidate`m-2`,
        candidate`content-['project-a/index.html']`,
      ])

      // We've filtered the module graph to only look in ./app/**/* so the
      // candidates from that project should be present
      await fs.expectFileToContain(filename, [
        //
        candidate`content-['project-a/app/index.js']`,
      ])

      // Even through we're filtering the module graph explicit sources are
      // additive and as such files from `project-b` should be included
      // because there is an explicit `@source` directive for it
      await fs.expectFileToContain(filename, [
        //
        candidate`content-['project-b/src/index.html']`,
      ])

      // The explicit source directive only covers HTML files, so the JS file
      // should not be included
      await fs.expectFileNotToContain(filename, [
        //
        candidate`content-['project-b/src/index.js']`,
      ])
    },
  )

  test(
    `source("…") must be a directory`,
    {
      fs: {
        'package.json': json`{}`,
        'pnpm-workspace.yaml': yaml`
          #
          packages:
            - project-a
        `,
        'project-a/package.json': txt`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'project-a/vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'project-a/index.html': html`
          <head>
            <link rel="stylesheet" href="/src/index.css" />
          </head>
          <body>
            <div class="underline m-2 content-['project-a/index.html']">Hello, world!</div>
            <script type="module" src="/app/index.js"></script>
          </body>
        `,
        'project-a/app/index.js': js`
          const className = "content-['project-a/app/index.js']"
          export default { className }
        `,
        'project-a/src/index.css': css`
          @import 'tailwindcss' source('../i-do-not-exist');
          @source '../../project-b/src/**/*.html';
        `,
        'project-b/src/index.html': html`
          <div
            class="content-['project-b/src/index.html']"
          />
        `,
        'project-b/src/index.js': js`
          const className = "content-['project-b/src/index.js']"
          module.exports = { className }
        `,
      },
    },
    async ({ root, fs, exec, expect }) => {
      await expect(() =>
        exec('pnpm vite build', { cwd: path.join(root, 'project-a') }, { ignoreStdErr: true }),
      ).rejects.toThrow('The `source(../i-do-not-exist)` does not exist')

      let files = await fs.glob('project-a/dist/**/*.css')
      expect(files).toHaveLength(0)
    },
  )

  test(
    'source(…) and `@source` are relative to the file they are in',
    {
      fs: {
        'package.json': json`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              ${transformer === 'lightningcss' ? `"lightningcss": "^1",` : ''}
              "vite": "^7"
            }
          }
        `,
        'vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            css: ${transformer === 'postcss' ? '{}' : "{ transformer: 'lightningcss' }"},
            build: { cssMinify: false },
            plugins: [tailwindcss()],
          })
        `,
        'index.html': html`
          <head>
            <link rel="stylesheet" href="/index.css" />
          </head>
          <body></body>
        `,
        'index.css': css` @import './project-a/src/index.css'; `,

        'project-a/src/index.css': css`
          /* Run auto-content detection in ../../project-b */
          @import 'tailwindcss/utilities' source('../../project-b');

          /* Explicitly using node_modules in the @source allows git ignored folders */
          @source '../../project-c';
        `,

        // Project A is the current folder, but we explicitly configured
        // `source(project-b)`, therefore project-a should not be included in
        // the output.
        'project-a/src/index.html': html`
          <div
            class="content-['SHOULD-NOT-EXIST-IN-OUTPUT'] content-['project-a/src/index.html']"
          ></div>
        `,

        // Project B is the configured `source(…)`, therefore auto source
        // detection should include known extensions and folders in the output.
        'project-b/src/index.html': html`
          <div
            class="content-['project-b/src/index.html']"
          ></div>
        `,

        // Project C should apply auto source detection, therefore known
        // extensions and folders should be included in the output.
        'project-c/src/index.html': html`
          <div
            class="content-['project-c/src/index.html']"
          ></div>
        `,
      },
    },
    async ({ fs, exec, spawn, root, expect }) => {
      await exec('pnpm vite build', { cwd: root })

      let content = await fs.dumpFiles('./dist/assets/*.css')

      expect(content).not.toContain(candidate`content-['project-a/src/index.html']`)
      expect(content).toContain(candidate`content-['project-b/src/index.html']`)
      expect(content).toContain(candidate`content-['project-c/src/index.html']`)
    },
  )
})

describe.each([
  [
    'build.outDir',
    `
      outDir: 'assets',
      rollupOptions: {
        output: {
          entryFileNames: 'entry.js',
          chunkFileNames: 'chunk.js',
          assetFileNames: 'style.css',
        },
      }
    `,
  ],
  [
    'a nested build.outDir',
    `
      outDir: 'build/assets',
      rollupOptions: {
        output: {
          entryFileNames: 'entry.js',
          chunkFileNames: 'chunk.js',
          assetFileNames: 'style.css',
        },
      }
    `,
  ],
  [
    'rollupOptions.output.dir',
    `
      rollupOptions: {
        output: {
          dir: 'assets',
          entryFileNames: 'entry.js',
          chunkFileNames: 'chunk.js',
          assetFileNames: 'style.css',
        },
      }
    `,
  ],
  [
    'an array of rollupOptions.output.dir values',
    `
      rollupOptions: {
        output: [
          {
            dir: 'assets',
            entryFileNames: 'entry.js',
            chunkFileNames: 'chunk.js',
            assetFileNames: 'style.css',
          },
          {
            dir: 'assets-secondary',
            entryFileNames: 'entry.js',
            chunkFileNames: 'chunk.js',
            assetFileNames: 'style.css',
          },
        ],
      }
    `,
  ],
])('watch mode with %s', (_, outputOptions) => {
  // https://github.com/tailwindlabs/tailwindcss/issues/17412
  test(
    'does not rebuild when writing build output',
    {
      fs: {
        'package.json': json`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              "vite": "6.2.3"
            }
          }
        `,
        'vite.config.ts': ts`
          import tailwindcss from '@tailwindcss/vite'
          import { defineConfig } from 'vite'

          export default defineConfig({
            build: {
              cssMinify: false,
              emptyOutDir: false,
              ${outputOptions},
            },
            plugins: [tailwindcss()],
          })
        `,
        'index.html': html`
          <main class="underline">Hello, world!</main>
          <script type="module" src="./src/app.js"></script>
        `,
        'src/app.js': js`import './app.css'`,
        'src/app.css': css`@import 'tailwindcss';`,
        'assets/entry.js': js`console.log('previous build')`,
        'assets/style.css': css`/* Previous build */`,
        'assets-secondary/entry.js': js`console.log('previous build')`,
        'assets-secondary/style.css': css`/* Previous build */`,
        'build/assets/entry.js': js`console.log('previous build')`,
        'build/assets/style.css': css`/* Previous build */`,
      },
    },
    async ({ spawn, expect }) => {
      let process = await spawn('pnpm vite build --watch')
      await process.onStdout((message) => message.includes('built in'))

      let result = await Promise.race([
        process.onStdout((message) => message.includes('built in')).then(() => 'rebuilt'),
        new Promise((resolve) => setTimeout(() => resolve('idle'), 2_000)),
      ])

      expect(result).toBe('idle')
    },
  )
})

// https://github.com/tailwindlabs/tailwindcss/issues/17412
test(
  'watch mode keeps explicit `@source` paths inside the build output directory',
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "6.2.3"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: {
            cssMinify: false,
            emptyOutDir: false,
            outDir: 'assets',
            rollupOptions: {
              output: {
                entryFileNames: 'entry.js',
                chunkFileNames: 'chunk.js',
                assetFileNames: 'style.css',
              },
            },
          },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <main class="underline">Hello, world!</main>
        <script type="module" src="./src/app.js"></script>
      `,
      'src/app.js': js`import './app.css'`,
      'src/app.css': css`
        @import 'tailwindcss';
        @source '../assets/source.html';
        @source '../assets/theme';
      `,
      'assets/entry.js': js`console.log('previous build')`,
      'assets/style.css': css`/* Previous build */`,
      'assets/source.html': html`<div class="font-black"></div>`,
      'assets/theme/snippet.html': html`<div class="italic"></div>`,
    },
  },
  async ({ spawn, fs, expect }) => {
    let process = await spawn('pnpm vite build --watch')
    await process.onStdout((message) => message.includes('built in'))

    await fs.expectFileToContain('assets/style.css', [
      candidate`underline`,
      candidate`font-black`,
      candidate`italic`,
    ])

    let result = await Promise.race([
      process.onStdout((message) => message.includes('built in')).then(() => 'rebuilt'),
      new Promise((resolve) => setTimeout(() => resolve('idle'), 2_000)),
    ])
    expect(result).toBe('idle')

    // A change to a real source file still rebuilds. Flush to drop the waiter
    // of the race above, which would otherwise take the next build.
    process.flush()
    await fs.write(
      'index.html',
      html`
        <main class="font-bold underline">Hello, world!</main>
        <script type="module" src="./src/app.js"></script>
      `,
    )
    await process.onStdout((message) => message.includes('built in'))
    await fs.expectFileToContain('assets/style.css', [candidate`font-bold`])
  },
)

// https://github.com/tailwindlabs/tailwindcss/issues/17412
test(
  'watch mode does not rebuild when a broad `@source` glob matches the build output',
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "6.2.3"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: {
            cssMinify: false,
            emptyOutDir: false,
            outDir: 'assets',
            rollupOptions: {
              output: {
                entryFileNames: 'entry.js',
                chunkFileNames: 'chunk.js',
                assetFileNames: 'style.css',
              },
            },
          },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <main class="underline">Hello, world!</main>
        <script type="module" src="./src/app.js"></script>
      `,
      'src/app.js': js`import './app.css'`,
      'src/app.css': css`
        @import 'tailwindcss';
        @source '../**/*.html';
      `,
      'assets/entry.js': js`console.log('previous build')`,
      'assets/style.css': css`/* Previous build */`,
      'assets/index.html': html`<div class="previous-build"></div>`,
    },
  },
  async ({ spawn, fs, expect }) => {
    let process = await spawn('pnpm vite build --watch')
    await process.onStdout((message) => message.includes('built in'))

    await fs.expectFileToContain('assets/style.css', [candidate`underline`])

    let result = await Promise.race([
      process.onStdout((message) => message.includes('built in')).then(() => 'rebuilt'),
      new Promise((resolve) => setTimeout(() => resolve('idle'), 2_000)),
    ])
    expect(result).toBe('idle')
  },
)

test(
  `demote Tailwind roots to regular CSS files and back to Tailwind roots`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: { cssMinify: false },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="underline">Hello, world!</div>
        </body>
      `,
      'about.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="font-bold">Tailwind Labs</div>
        </body>
      `,
      'src/index.css': css`@import 'tailwindcss';`,
    },
  },
  async ({ spawn, fs, expect }) => {
    let process = await spawn('pnpm vite dev')
    await process.onStdout((m) => m.includes('ready in'))

    let url = ''
    await process.onStdout((m) => {
      let match = /Local:\s*(http.*)\//.exec(m)
      if (match) url = match[1]
      return Boolean(url)
    })

    await retryAssertion(async () => {
      let styles = await fetchStyles(url, '/index.html')
      expect(styles).toContain(candidate`underline`)
      expect(styles).toContain(candidate`font-bold`)
    })

    await retryAssertion(async () => {
      // We change the CSS file so it is no longer a valid Tailwind root.
      await fs.write('src/index.css', css`@import 'tailwindcss';`)

      let styles = await fetchStyles(url)
      expect(styles).toContain(candidate`underline`)
      expect(styles).toContain(candidate`font-bold`)
    })
  },
)

test(
  `does not interfere with ?raw and ?url static asset handling`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: { cssMinify: false },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <head>
          <script type="module" src="./src/index.js"></script>
        </head>
      `,
      'src/index.js': js`
        import url from './index.css?url'
        import raw from './index.css?raw'
      `,
      'src/index.css': css`@import 'tailwindcss';`,
    },
  },
  async ({ spawn, expect }) => {
    let process = await spawn('pnpm vite dev')
    await process.onStdout((m) => m.includes('ready in'))

    let baseUrl = ''
    await process.onStdout((m) => {
      let match = /Local:\s*(http.*)\//.exec(m)
      if (match) baseUrl = match[1]
      return Boolean(baseUrl)
    })

    await retryAssertion(async () => {
      // We have to load the .js file first so that the static assets are
      // resolved
      await fetch(`${baseUrl}/src/index.js`).then((r) => r.text())

      let [raw, url] = await Promise.all([
        fetch(`${baseUrl}/src/index.css?raw`).then((r) => r.text()),
        fetch(`${baseUrl}/src/index.css?url`).then((r) => r.text()),
      ])

      expect(firstLine(raw)).toBe(`export default "@import 'tailwindcss';"`)
      expect(firstLine(url)).toBe(`export default "/src/index.css"`)
    })
  },
)

test(
  `does not interfere with ?commonjs-proxy modules`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^",
            "plotly.js": "^3",
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: { cssMinify: false },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <head>
          <script type="module" src="./src/index.js"></script>
        </head>
      `,
      'src/index.js': js`import Plotly from 'plotly.js/lib/core'`,

      // `plotly.js` pulls in `es5-ext`, which has a build script. As of pnpm
      // v10, build scripts only run when explicitly allowed.
      'pnpm-workspace.yaml': yaml`
        #
        allowBuilds:
          es5-ext: true
      `,
    },
  },
  async ({ exec, expect, fs }) => {
    await exec('pnpm vite build')

    let files = await fs.glob('dist/**/*.css')
    expect(files).toHaveLength(1)
    let [filename] = files[0]

    await fs.expectFileToContain(filename, [candidate`maplibregl-map`])
  },
)

function firstLine(str: string) {
  return str.split('\n')[0]
}

test(
  'optimize option: disabled',
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: { cssMinify: false },
          plugins: [tailwindcss({ optimize: false })],
        })
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="focus:text-[black]">Hello, world!</div>
        </body>
      `,
      'src/index.css': css`
        @reference 'tailwindcss/theme';
        @import 'tailwindcss/utilities';
      `,
    },
  },
  async ({ exec, expect, fs }) => {
    await exec('pnpm vite build')

    // Should not be minified when optimize is disabled
    expect((await fs.dumpFiles('dist/**/*.css')).replace(/-([-_a-zA-Z0-9]*?)\.css/g, '-<hash>.css'))
      .toMatchInlineSnapshot(`
        "
        --- dist/assets/index-<hash>.css ---
        .focus\\:text-\\[black\\]:focus {
          color: black;
        }
        "
      `)
  },
)

test(
  'optimize option: enabled with minify disabled',
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          build: { cssMinify: false },
          plugins: [tailwindcss({ optimize: { minify: false } })],
        })
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="hover:text-[black]">Hello, world!</div>
        </body>
      `,
      'src/index.css': css`
        @reference 'tailwindcss/theme';
        @import 'tailwindcss/utilities';
      `,
    },
  },
  async ({ exec, expect, fs }) => {
    await exec('pnpm vite build')

    expect((await fs.dumpFiles('dist/**/*.css')).replace(/-([-_a-zA-Z0-9]*?)\.css/g, '-<hash>.css'))
      .toMatchInlineSnapshot(`
      "
      --- dist/assets/index-<hash>.css ---
      @media (hover: hover) {
        .hover\\:text-\\[black\\]:hover {
          color: #000;
        }
      }
      "
    `)
  },
)

test(
  `the plugin works when using the environment API`,
  {
    fs: {
      'package.json': txt`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^7"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          plugins: [tailwindcss()],
          builder: {},
          environments: {
            server: {
              build: {
                cssMinify: false,
                emitAssets: true,
                rollupOptions: { input: './src/server.ts' },
              },
            },
          },
        })
      `,
      // Has to exist or the build fails
      'index.html': html`
        <div class="content-['index.html']"></div>
      `,
      'src/server.ts': js`
        // Import the stylesheet in the server build
        import a from './index.css?url'
        console.log(a)
      `,
      'src/index.css': css`
        @reference 'tailwindcss/theme';
        @import 'tailwindcss/utilities';
      `,
    },
  },
  async ({ root, fs, exec, expect }) => {
    await exec('pnpm vite build', { cwd: root })

    let files = await fs.glob('dist/**/*.css')
    expect(files).toHaveLength(1)
    let [filename] = files[0]

    await fs.expectFileToContain(filename, [candidate`content-['index.html']`])
  },
)

test(
  `environments that build again with the same plugin instance use the latest sources`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^8"
          }
        }
      `,
      '.gitignore': txt`
        node_modules/
        dist/
        # The build script contains the candidate that it adds later
        build.mjs
      `,
      // A long-lived process (e.g. a framework that builds again after a change)
      // can build the same environments more than once. The environments share
      // one plugin instance, so the second round must not use the candidates
      // that were scanned in the first round.
      'build.mjs': js`
        import fs from 'node:fs/promises'
        import tailwindcss from '@tailwindcss/vite'
        import { createBuilder } from 'vite'

        let builder = await createBuilder({
          configFile: false,
          logLevel: 'error',
          plugins: [tailwindcss()],
          builder: { sharedPlugins: true },
          environments: {
            client: {
              build: { outDir: 'dist/client' },
            },
            server: {
              build: {
                emitAssets: true,
                outDir: 'dist/server',
                rolldownOptions: { input: './src/server.js' },
              },
            },
          },
        })

        await builder.build(builder.environments.client)
        await builder.build(builder.environments.server)

        // Add a candidate, and change the stylesheet so that its compiler and
        // its scanner are set up again.
        let html = await fs.readFile('index.html', 'utf8')
        await fs.writeFile('index.html', html.replace('underline', 'underline font-bold'))
        await fs.appendFile('src/index.css', ' .changed { color: red; }')

        // Vite empties the output directory of an environment only once
        await fs.rm('dist', { recursive: true, force: true })

        await builder.build(builder.environments.client)
        await builder.build(builder.environments.server)
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="underline">Hello, world!</div>
        </body>
      `,
      'src/server.js': js`
        import styles from './index.css?url'
        console.log(styles)
      `,
      'src/index.css': css`@import 'tailwindcss';`,
    },
  },
  async ({ fs, exec, expect }) => {
    await exec('node build.mjs')

    for (let pattern of ['dist/client/**/*.css', 'dist/server/**/*.css']) {
      let files = await fs.glob(pattern)
      expect(files).toHaveLength(1)
      let [filename] = files[0]

      await fs.expectFileToContain(filename, [
        candidate`underline`,
        candidate`font-bold`,
        '.changed',
      ])
    }
  },
)

test(
  `environments that build again with the same plugin instance don't keep removed candidates`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^8"
          }
        }
      `,
      '.gitignore': txt`
        node_modules/
        dist/
        # The build script contains the candidate that it removes later
        build.mjs
      `,
      // A build that runs again generates the CSS of the current sources, like a
      // build in a new process does
      'build.mjs': js`
        import fs from 'node:fs/promises'
        import tailwindcss from '@tailwindcss/vite'
        import { createBuilder } from 'vite'

        let builder = await createBuilder({
          configFile: false,
          logLevel: 'error',
          plugins: [tailwindcss()],
        })

        await builder.build(builder.environments.client)

        let html = await fs.readFile('index.html', 'utf8')
        await fs.writeFile('index.html', html.replace('underline font-bold', 'underline'))

        // Vite empties the output directory of an environment only once
        await fs.rm('dist', { recursive: true, force: true })

        await builder.build(builder.environments.client)
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="underline font-bold">Hello, world!</div>
        </body>
      `,
      'src/index.css': css`@import 'tailwindcss';`,
    },
  },
  async ({ fs, exec, expect }) => {
    await exec('node build.mjs')

    let files = await fs.glob('dist/**/*.css')
    expect(files).toHaveLength(1)
    let [filename] = files[0]

    await fs.expectFileToContain(filename, [candidate`underline`])
    await fs.expectFileNotToContain(filename, [candidate`font-bold`])
  },
)

// https://github.com/tailwindlabs/tailwindcss/issues/20808
// Vite 6 added the Environment API, so earlier versions build one environment
describe.each([['6.0.0'], ['^6'], ['^7'], ['^8']])('Using Vite %s', (version) => {
  test(
    `multi-environment builds compile shared CSS only once`,
    {
      fs: {
        'package.json': json`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              "vite": "${version}"
            }
          }
        `,
        '.gitignore': txt`
          node_modules/
          dist/
        `,
        // In a multi-environment build (e.g. SvelteKit SSR + client) the same
        // CSS file is transformed once per environment with identical inputs.
        // The plugin caches the generated CSS across environments, so the
        // compiler only runs once. A JS plugin that records every time it is
        // loaded proves the compiler ran a single time.
        'build.mjs': js`
          import tailwindcss from '@tailwindcss/vite'
          import { createBuilder } from 'vite'

          let builder = await createBuilder({
            configFile: false,
            logLevel: 'error',
            plugins: [tailwindcss()],
            builder: { sharedPlugins: true },
            environments: {
              client: {
                build: { outDir: 'dist/client' },
              },
              server: {
                build: {
                  emitAssets: true,
                  outDir: 'dist/server',
                  rollupOptions: { input: './src/server.js' },
                },
              },
            },
          })

          await builder.build(builder.environments.client)
          await builder.build(builder.environments.server)
        `,
        'index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline">Hello, world!</div>
          </body>
        `,
        'src/server.js': js`
          import styles from './index.css?url'
          console.log(styles)
        `,
        'src/plugin.js': js`
          import fs from 'node:fs'
          import plugin from 'tailwindcss/plugin'

          fs.appendFileSync(new URL('./compile-count.txt', import.meta.url), 'compiled;')

          export default plugin(function () {})
        `,
        'src/index.css': css`
          @import 'tailwindcss';
          @plugin './plugin.js';
        `,
      },
    },
    async ({ fs, exec, expect }) => {
      await exec('node build.mjs')

      // The compiler ran once, even though both environments transformed the
      // same stylesheet.
      expect(await fs.read('src/compile-count.txt')).toBe('compiled;')

      // Both environments still emit identical CSS.
      let [clientCss] = await fs.glob('dist/client/**/*.css')
      let [serverCss] = await fs.glob('dist/server/**/*.css')
      expect(clientCss).toBeDefined()
      expect(serverCss).toBeDefined()
      expect(await fs.read(clientCss[0])).toBe(await fs.read(serverCss[0]))
    },
  )
})

describe.each([['5.2.0'], ['^8']])('Using Vite %s', (version) => {
  test(
    `builds that run again with the same plugin instance don't reuse the CSS of an earlier build`,
    {
      fs: {
        'package.json': json`
          {
            "type": "module",
            "dependencies": {
              "@tailwindcss/vite": "workspace:^",
              "tailwindcss": "workspace:^"
            },
            "devDependencies": {
              "vite": "${version}"
            }
          }
        `,
        '.gitignore': txt`
          node_modules/
          dist/
          # The build script contains the candidate that it adds later
          build.mjs
        `,
        // A long-running process can build again with the same plugin instance.
        // The stylesheet stays the same, but its candidates change.
        'build.mjs': js`
          import fs from 'node:fs/promises'
          import tailwindcss from '@tailwindcss/vite'
          import { build } from 'vite'

          let plugins = tailwindcss()
          await build({ configFile: false, logLevel: 'error', plugins: [plugins] })

          let html = await fs.readFile('index.html', 'utf8')
          await fs.writeFile('index.html', html.replace('underline', 'underline font-bold'))
          await fs.rm('dist', { recursive: true, force: true })

          await build({ configFile: false, logLevel: 'error', plugins: [plugins] })
        `,
        'index.html': html`
          <head>
            <link rel="stylesheet" href="./src/index.css" />
          </head>
          <body>
            <div class="underline">Hello, world!</div>
          </body>
        `,
        'src/index.css': css`@import 'tailwindcss';`,
      },
    },
    async ({ fs, exec, expect }) => {
      await exec('node build.mjs')

      let files = await fs.glob('dist/**/*.css')
      expect(files).toHaveLength(1)
      let [filename] = files[0]

      await fs.expectFileToContain(filename, [candidate`underline`, candidate`font-bold`])
    },
  )
})

// https://github.com/tailwindlabs/tailwindcss/issues/20501
test(
  `finished builds don't keep their compilers in memory`,
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "^8"
          }
        }
      `,
      '.gitignore': txt`
        node_modules/
        dist/
      `,
      'plugin.mjs': js`
        export default function ({ matchUtilities }) {
          // Lives as long as the compiler, which keeps the utilities of its plugins
          let utility = { property: '--tracked' }
          globalThis.compilers.push(new WeakRef(utility))

          matchUtilities(
            { tracked: (value) => ({ [utility.property]: value }) },
            { values: { DEFAULT: '1' } },
          )
        }
      `,
      'compilers.mjs': js`
        import { setTimeout } from 'node:timers/promises'

        globalThis.compilers = []

        export async function report(label) {
          for (let i = 0; i < 5; i++) {
            await setTimeout(10)
            gc()
          }

          let alive = globalThis.compilers.filter((compiler) => compiler.deref() !== undefined)
          console.log(
            label + ': ' + globalThis.compilers.length + ' compiler(s), ' + alive.length + ' alive',
          )
        }
      `,
      // A long-running process (e.g. Astro, which renders its pages after the
      // build) can keep the plugin after a build is done
      'build.mjs': js`
        import tailwindcss from '@tailwindcss/vite'
        import { build } from 'vite'
        import { report } from './compilers.mjs'

        let plugins = tailwindcss()
        await build({ configFile: false, logLevel: 'error', plugins: [plugins] })
        await report('built')

        // Keep the plugin alive until here
        console.log(plugins.length + ' plugins')
      `,
      // An environment can turn off the watch mode of the config
      'no-watch.mjs': js`
        import tailwindcss from '@tailwindcss/vite'
        import { createBuilder } from 'vite'
        import { report } from './compilers.mjs'

        let plugins = tailwindcss()
        let builder = await createBuilder({
          configFile: false,
          logLevel: 'error',
          plugins: [
            plugins,
            {
              name: 'no-watch',
              configEnvironment(name, options) {
                options.build ??= {}
                options.build.watch = null
              },
            },
          ],
          builder: { sharedConfigBuild: true },
          build: { watch: {} },
          environments: { client: { build: { outDir: 'dist' } } },
        })
        await builder.build(builder.environments.client)
        await report('built without a watcher')

        // Keep the plugin alive until here
        console.log(plugins.length + ' plugins')
      `,
      'watch.mjs': js`
        import tailwindcss from '@tailwindcss/vite'
        import { build } from 'vite'
        import { report } from './compilers.mjs'

        let plugins = tailwindcss()
        let watcher = await build({
          configFile: false,
          logLevel: 'error',
          plugins: [plugins],
          build: { watch: {} },
        })

        await new Promise((resolve, reject) => {
          watcher.on('event', (event) => {
            if (event.code === 'END') resolve()
            if (event.code === 'ERROR') reject(event.error)
          })
        })
        await report('watching')

        await watcher.close()
        await report('closed')

        // Keep the plugin alive until here
        console.log(plugins.length + ' plugins')
      `,
      'index.html': html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="underline">Hello, world!</div>
        </body>
      `,
      'src/index.css': css`
        @import 'tailwindcss';
        @plugin '../plugin.mjs';
      `,
    },
  },
  async ({ exec, expect }) => {
    expect(await exec('node --expose-gc build.mjs')).toContain('built: 1 compiler(s), 0 alive')
    expect(await exec('node --expose-gc no-watch.mjs')).toContain(
      'built without a watcher: 1 compiler(s), 0 alive',
    )

    let output = await exec('node --expose-gc watch.mjs')

    // Rebuilds use the compiler again, until the watcher closes
    expect(output).toContain('watching: 1 compiler(s), 1 alive')
    expect(output).toContain('closed: 1 compiler(s), 0 alive')
  },
)

// https://github.com/tailwindlabs/tailwindcss/issues/17532
test(
  'deleting a file should not crash Vite',
  {
    fs: {
      'package.json': json`
        {
          "type": "module",
          "dependencies": {
            "@tailwindcss/vite": "workspace:^",
            "tailwindcss": "workspace:^"
          },
          "devDependencies": {
            "vite": "6.2.5"
          }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <body>
          <div id="app" class="underline"></div>
          <script type="module" src="./src/main.js"></script>
        </body>
      `,
      'src/index.css': css`@import 'tailwindcss';`,
      'src/main.js': js`
        import iconUrl from './assets/icon.svg?url'
        import './index.css'

        document.querySelector('#app').innerHTML = iconUrl
      `,
      'src/assets/icon.svg': html`
        <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1">
          <rect class="fill-red-500" width="1" height="1" />
        </svg>
       `,
    },
  },
  async ({ fs, spawn, expect }) => {
    let process = await spawn('pnpm vite dev')
    await process.onStdout((m) => m.includes('ready in'))

    let url = ''
    await process.onStdout((m) => {
      let match = /Local:\s*(http.*)\//.exec(m)
      if (match) url = match[1]
      return Boolean(url)
    })

    await retryAssertion(async () => {
      let [main, css] = await Promise.all([
        fetch(`${url}/src/main.js`).then((r) => r.text()),
        fetch(`${url}/src/index.css`).then((r) => r.text()),
      ])

      expect(main).toContain('/src/assets/icon.svg?import&url')
      expect(main).toContain('/src/index.css')
      expect(css).toContain('.fill-red-500')
    })

    process.flush()

    let unexpectedError = process.onStderr((m) => {
      return /error|crash|panic/i.test(m)
    })

    await fs.write(
      'src/main.js',
      js`
        import './index.css'
        document.querySelector('#app').innerHTML = 'Hello World'
      `,
    )

    await fs.delete('src/assets/icon.svg')

    let result = await Promise.race([
      unexpectedError.then(() => 'stderr'),
      new Promise((resolve) => setTimeout(() => resolve('timeout'), 500)),
    ])

    expect(result).toBe('timeout')

    await retryAssertion(async () => {
      let response = await fetch(`${url}/src/index.css?t=${Date.now()}`)
      expect(response.status).toBe(200)
    })
  },
)
