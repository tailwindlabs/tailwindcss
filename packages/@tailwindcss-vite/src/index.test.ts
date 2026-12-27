import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createServer, type ViteDevServer } from 'vite'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import tailwind from './index'

async function waitForMtimeTick() {
  await new Promise((resolve) => setTimeout(resolve, 50))
}

describe('failed compile cache invalidation', () => {
  let dir: string
  let server: ViteDevServer | null = null

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'tw-vite-'))
    await mkdir(path.join(dir, 'src'), { recursive: true })
    await mkdir(path.join(dir, 'node_modules'), { recursive: true })
    await symlink(
      path.resolve(__dirname, '../../tailwindcss'),
      path.join(dir, 'node_modules/tailwindcss'),
      'dir',
    )
  })

  afterEach(async () => {
    if (server) {
      await server.close()
      server = null
    }
    await rm(dir, { recursive: true, force: true })
  })

  async function startServer() {
    server = await createServer({
      root: dir,
      configFile: false,
      logLevel: 'silent',
      server: { middlewareMode: true, watch: null },
      plugins: [tailwind()],
    })
    let env = server.environments.client
    return {
      server,
      env,
      async transform(url = '/src/app.css') {
        env.moduleGraph.invalidateAll()
        return env.transformRequest(url)
      },
    }
  }

  test('repeated requests after a failed compile keep failing and recover once fixed', async () => {
    await writeFile(path.join(dir, 'src/theme.css'), '.theme-a { color: red; }\n')
    await writeFile(
      path.join(dir, 'src/app.css'),
      '@import "tailwindcss";\n@import "./theme.css";\n',
    )

    let { transform } = await startServer()

    let initial = await transform()
    expect(initial?.code).toContain('.theme-a')

    // Break an imported stylesheet
    await waitForMtimeTick()
    await writeFile(path.join(dir, 'src/theme.css'), '.theme-b { @apply nope; }\n')

    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)
    // A second request without editing any file must still fail instead of returning stale CSS
    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)

    // Fixing to new valid CSS recovers cleanly
    await waitForMtimeTick()
    await writeFile(path.join(dir, 'src/theme.css'), '.theme-c { color: blue; }\n')

    let fixedNew = await transform()
    expect(fixedNew?.code).toContain('.theme-c')
    expect(fixedNew?.code).not.toContain('.theme-a')

    // Break again, verify repeated failure, then revert back to the original valid CSS
    await waitForMtimeTick()
    await writeFile(path.join(dir, 'src/theme.css'), '.theme-b { @apply nope; }\n')

    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)
    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)

    await waitForMtimeTick()
    await writeFile(path.join(dir, 'src/theme.css'), '.theme-a { color: red; }\n')

    let fixedOriginal = await transform()
    expect(fixedOriginal?.code).toContain('.theme-a')
    expect(fixedOriginal?.code).not.toContain('.theme-c')
  })

  test('broken on first compile fails repeatedly, watches the imported file, and recovers once fixed', async () => {
    let themePath = path.join(dir, 'src/theme.css')
    await writeFile(themePath, '.theme-b { @apply nope; }\n')
    await writeFile(
      path.join(dir, 'src/app.css'),
      '@import "tailwindcss";\n@import "./theme.css";\n',
    )

    let { env, transform } = await startServer()

    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)
    await expect(transform()).rejects.toThrow(/Cannot apply unknown utility class `nope`/)

    // The broken imported file must still be registered as a watched dependency
    expect(env.pluginContainer.watchFiles.has(themePath)).toBe(true)

    await waitForMtimeTick()
    await writeFile(themePath, '.theme-fixed { color: green; }\n')

    let recovered = await transform()
    expect(recovered?.code).toContain('.theme-fixed')
  })

  test('error thrown during build() fails repeatedly and recovers without retaining the bad candidate', async () => {
    await writeFile(path.join(dir, 'index.html'), '<div class="boom-[red]"></div>\n')
    await writeFile(
      path.join(dir, 'src/plugin.js'),
      `export default function ({ matchUtilities }) {
        matchUtilities({
          boom: (value) => {
            if (value === 'bad') throw new Error('boom failed')
            return { color: value }
          },
        })
      }\n`,
    )
    await writeFile(
      path.join(dir, 'src/app.css'),
      '@import "tailwindcss";\n@plugin "./plugin.js";\n',
    )

    let { transform } = await startServer()

    let initial = await transform()
    expect(initial?.code).toContain('color: red')

    await waitForMtimeTick()
    await writeFile(path.join(dir, 'index.html'), '<div class="boom-[bad]"></div>\n')

    await expect(transform()).rejects.toThrow(/boom failed/)
    await expect(transform()).rejects.toThrow(/boom failed/)

    // Fixing the template recovers cleanly and keeps earlier valid candidates
    await waitForMtimeTick()
    await writeFile(path.join(dir, 'index.html'), '<div class="boom-[blue]"></div>\n')

    let recovered = await transform()
    expect(recovered?.code).toContain('color: red')
    expect(recovered?.code).toContain('color: blue')
  })
})
