import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { args } from '../../utils/args'
import { handle, options } from './index'

it.each(['output.css', 'styles/theme[1].css', 'styles/theme{1,2}.css'])(
  'ignores the previous %s without excluding other stylesheets',
  async (output) => {
    let cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'tailwindcss-'))
    try {
      await fs.mkdir(path.join(cwd, 'styles'))
      await fs.writeFile(
        path.join(cwd, 'input.css'),
        '@theme { --color-old: red; --color-new: blue; --color-brand: green; } @tailwind utilities;',
      )
      await fs.writeFile(
        path.join(cwd, 'styles/theme1.css'),
        '.brand { color: var(--color-brand); }',
      )

      async function build(candidate: string) {
        await fs.writeFile(path.join(cwd, 'index.html'), `<div class="${candidate}"></div>`)
        await handle(args(options(), ['--cwd', cwd, '-i', 'input.css', '-o', output, '--silent']))
        return fs.readFile(path.join(cwd, output), 'utf8')
      }

      expect(await build('text-old')).toContain('var(--color-old)')
      let css = await build('text-new')
      expect(css).toContain('var(--color-new)')
      expect(css).toContain('--color-brand:')
      expect(css).not.toContain('--color-old')
      expect(await build('text-new')).toBe(css)
    } finally {
      await fs.rm(cwd, { recursive: true, force: true })
    }
  },
)
