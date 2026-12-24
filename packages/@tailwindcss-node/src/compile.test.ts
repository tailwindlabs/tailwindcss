import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import { compile } from './compile'

test('does not report a same-named package when a custom resolver aliases the import', async () => {
  let dir = await realpath(await mkdtemp(path.join(tmpdir(), 'tw-node-alias')))

  try {
    // The import is aliased to a local stylesheet.
    await mkdir(path.join(dir, 'styles'))
    let aliased = path.join(dir, 'styles', 'aliased.css')
    await writeFile(aliased, `.aliased { color: green; }`)

    // A package with the same name also exists in `node_modules`. It is not
    // part of this build, so it must not be reported as a dependency.
    let pkgDir = path.join(dir, 'node_modules', 'dep-css')
    await mkdir(pkgDir, { recursive: true })
    let pkgStylesheet = path.join(pkgDir, 'index.css')
    await writeFile(pkgStylesheet, `.package { color: red; }`)
    await writeFile(
      path.join(pkgDir, 'package.json'),
      JSON.stringify({ name: 'dep-css', style: 'index.css' }),
    )

    let dependencies: string[] = []
    await compile(`@import "dep-css";\n@tailwind utilities;`, {
      base: dir,
      from: path.join(dir, 'input.css'),
      onDependency: (file) => dependencies.push(file),
      customCssResolver: async (id) => (id === 'dep-css' ? aliased : undefined),
    })

    expect(dependencies).toContain(aliased)
    expect(dependencies).not.toContain(pkgStylesheet)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
