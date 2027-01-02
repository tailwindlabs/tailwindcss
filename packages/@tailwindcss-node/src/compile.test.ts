import { createRequire } from 'node:module'
import { expect, test } from 'vitest'
import { compile } from './compile'

test('`jiti` is not loaded for a stylesheet without a `@config` or `@plugin`', async () => {
  let compiler = await compile('@tailwind utilities;', { base: __dirname, onDependency() {} })

  expect(compiler.build(['underline'])).toContain('text-decoration-line: underline;')
  expect(
    Object.keys(createRequire(import.meta.url).cache).filter((file) => /[\\/]jiti[\\/]/.test(file)),
  ).toEqual([])
})
