import { utimes } from 'node:fs/promises'
import path from 'node:path'

import { candidate, css, html, json, test, ts, txt } from '../utils'

test(
  'persists scanner cache in Vite cacheDir across builds without serving stale classes',
  {
    fs: {
      '.gitignore': txt`dist/`,
      'package.json': json`
        {
          "type": "module",
          "dependencies": { "@tailwindcss/vite": "workspace:^", "tailwindcss": "workspace:^" },
          "devDependencies": { "vite": "^8" }
        }
      `,
      'vite.config.ts': ts`
        import tailwindcss from '@tailwindcss/vite'
        import { defineConfig } from 'vite'

        export default defineConfig({
          cacheDir: '.vite-cache',
          build: { cssMinify: false },
          plugins: [tailwindcss()],
        })
      `,
      'index.html': html`
        <link rel="stylesheet" href="./src/index.css" />
        <div class="underline"></div>
      `,
      'src/extra.html': html`
        <div class="font-bold"></div>
      `,
      'src/index.css': css`
        @reference 'tailwindcss/theme';
        @import 'tailwindcss/utilities';
      `,
    },
  },
  async ({ root, exec, fs, expect }) => {
    let past = new Date(Date.now() - 30_000)
    await utimes(path.join(root, 'index.html'), past, past)
    await utimes(path.join(root, 'src/extra.html'), past, past)

    await exec('pnpm vite build')
    expect(await fs.glob('.vite-cache/tailwindcss/scanner-*.bin')).toHaveLength(1)
    let [, css1] = (await fs.glob('dist/**/*.css'))[0]
    expect(css1).toContain(candidate`underline`)
    expect(css1).toContain(candidate`font-bold`)

    // Warm build reuses the cache with identical output.
    await exec('pnpm vite build')
    expect((await fs.glob('dist/**/*.css'))[0][1]).toEqual(css1)

    // Editing and deleting files invalidates affected cache entries.
    await fs.write(
      'index.html',
      html`
        <link rel="stylesheet" href="./src/index.css" />
        <div class="italic"></div>
      `,
    )
    await fs.delete('src/extra.html')
    await exec('pnpm vite build')

    let [, css3] = (await fs.glob('dist/**/*.css'))[0]
    expect(css3).toContain(candidate`italic`)
    expect(css3).not.toContain(candidate`underline`)
    expect(css3).not.toContain(candidate`font-bold`)
  },
)
