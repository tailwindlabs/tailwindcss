import dedent from 'dedent'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from 'vitest'
import type { DesignSystem } from '../../../../tailwindcss/src/design-system'
import { migrateJsConfig } from './migrate-js-config'

const js = dedent

test.each([
  [
    'exported through a function call',
    js`
      const define = (config) => config

      module.exports = define({ plugins: ['plugin1'] })
    `,
  ],
  [
    'added after the config object was created',
    js`
      const config = { plugins: ['plugin1'] }
      config.plugins.push('plugin2')

      module.exports = config
    `,
  ],
])('does not migrate a config with plugins %s', async (_, source) => {
  let base = await fs.mkdtemp(path.join(os.tmpdir(), 'tailwind-upgrade-'))
  try {
    let configPath = path.join(base, 'tailwind.config.cjs')
    await fs.writeFile(configPath, source)

    // The design system is not used when the config cannot be migrated
    expect(await migrateJsConfig({} as DesignSystem, configPath, base)).toEqual(null)
  } finally {
    await fs.rm(base, { recursive: true, force: true })
  }
})
