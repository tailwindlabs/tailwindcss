import { createRequire } from 'node:module'
import { expect, test } from 'vitest'

// The modules Node loaded through `require`, keyed by file path. Under the
// test runner, `process.moduleLoadList` does not record these loads, but
// `require.cache` does.
function lightningCssModules() {
  return Object.keys(createRequire(import.meta.url).cache ?? {}).filter((entry) =>
    entry.includes('lightningcss'),
  )
}

// https://github.com/tailwindlabs/tailwindcss/issues/20628
test('does not load lightningcss until optimize() is called', async () => {
  let before = new Set(lightningCssModules())

  let { optimize } = await import('./optimize')

  // Importing the module must not load lightningcss. Only modules loaded by
  // this import count, so other test files that already loaded it do not
  // affect the result.
  expect(lightningCssModules().filter((entry) => !before.has(entry))).toEqual([])

  // Calling optimize() loads lightningcss and still optimizes the CSS.
  let result = optimize('.foo { color: red }')
  expect(result.code).toContain('color: red')
  expect(lightningCssModules().length).toBeGreaterThan(before.size)
}, 180_000)
