import { utimes } from 'node:fs/promises'
import path from 'node:path'

import { candidate, css, html, json, test, ts, txt } from '../utils'

test(
  'persists scanner cache in Vite cacheDir across builds without serving stale classes',
  {
    fs: {
      '.gitignore': txt`
        dist/
      `,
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
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="underline">Hello</div>
        </body>
      `,
      'src/extra.html': html`
        <div class="font-bold">Extra</div>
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

    // Cold build populates the scanner cache inside Vite's cacheDir.
    await exec('pnpm vite build')
    let cacheFiles = await fs.glob('.vite-cache/tailwindcss/scanner-*.bin')
    expect(cacheFiles).toHaveLength(1)

    let [, css1] = (await fs.glob('dist/**/*.css'))[0]
    expect(css1).toContain(candidate`underline`)
    expect(css1).toContain(candidate`font-bold`)

    // Warm build reuses the cache and produces identical CSS.
    await exec('pnpm vite build')
    let [, css2] = (await fs.glob('dist/**/*.css'))[0]
    expect(css2).toEqual(css1)

    // Editing and deleting files invalidates only the affected entries.
    await fs.write(
      'index.html',
      html`
        <head>
          <link rel="stylesheet" href="./src/index.css" />
        </head>
        <body>
          <div class="italic">Hello</div>
        </body>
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
