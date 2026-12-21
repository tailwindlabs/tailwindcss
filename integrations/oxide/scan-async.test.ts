import { html, js, json, test } from '../utils'

test(
  'scanAsync shares state with scan and prevents overlapping access to the same scanner',
  {
    fs: {
      'package.json': json`
        {
          "dependencies": {
            "@tailwindcss/oxide": "workspace:^"
          }
        }
      `,
      'src/index.html': html`<div class="underline flex"></div>`,
      'index.mjs': js`
        import assert from 'node:assert/strict'
        import { writeFileSync } from 'node:fs'
        import { resolve } from 'node:path'
        import { Scanner } from '@tailwindcss/oxide'

        let sources = [{ base: resolve('src'), pattern: '*.html', negated: false }]
        let scanner = new Scanner({ sources })
        let other = new Scanner({ sources })
        let expected = other.scan()

        let pending = scanner.scanAsync()
        assert.throws(() => scanner.scanAsync())
        assert.throws(() => scanner.scan())
        assert.throws(() => scanner.scanFiles([]))
        assert.throws(() => scanner.files)
        assert.throws(() => scanner.scannedFiles)
        assert.throws(() => scanner.globs)

        let [first, second] = await Promise.all([pending, other.scanAsync()])
        assert.deepEqual(first, expected)
        assert.deepEqual(second, expected)
        assert.deepEqual(scanner.files, other.files)
        assert.deepEqual(scanner.globs, other.globs)
        assert.deepEqual(scanner.scannedFiles, scanner.files)

        assert.deepEqual(scanner.scan(), expected)
        assert.deepEqual(scanner.scannedFiles, [])

        writeFileSync('src/new.html', '<div class="grid"></div>')
        assert.deepEqual(await scanner.scanAsync(), other.scan())
        assert.deepEqual(scanner.scannedFiles, [resolve('src/new.html')])
        assert.ok(scanner.scan().includes('grid'))
      `,
    },
  },
  async ({ exec }) => {
    await exec('node index.mjs')
  },
)
