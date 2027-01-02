import { cloneCandidate } from '../../../../tailwindcss/src/candidate'
import type { Config } from '../../../../tailwindcss/src/compat/plugin-api'
import type { DesignSystem } from '../../../../tailwindcss/src/design-system'
import type { Writable } from '../../../../tailwindcss/src/types'
import * as ValueParser from '../../../../tailwindcss/src/value-parser'
import * as version from '../../utils/version'

const GRADIENTS = new Map([
  // A linear gradient without a direction goes to the bottom
  ['linear-gradient', { root: 'bg-linear', defaultValue: 'to-b' }],
  ['radial-gradient', { root: 'bg-radial', defaultValue: null }],
  ['conic-gradient', { root: 'bg-conic', defaultValue: null }],
])

// Tailwind CSS v3 had no utilities for radial and conic gradients, so projects
// passed `var(--tw-gradient-stops)` to their own gradients. In v4 these stops
// only work together with `--tw-gradient-position`, which the built-in gradient
// utilities set.
//
// E.g.:
//
// ```
// bg-[radial-gradient(var(--tw-gradient-stops))]                => bg-radial
// bg-[radial-gradient(ellipse_at_top,var(--tw-gradient-stops))] => bg-radial-[ellipse_at_top]
// ```
//
// This also handles named values, where the gradient is defined in the
// `backgroundImage` theme.
export function migrateCustomGradients(
  designSystem: DesignSystem,
  _userConfig: Config | null,
  rawCandidate: string,
): string {
  if (!version.isMajor(3)) return rawCandidate

  for (let candidate of designSystem.parseCandidate(rawCandidate)) {
    if (candidate.kind !== 'functional' || candidate.root !== 'bg') continue
    if (!candidate.value || candidate.modifier) continue

    let value =
      candidate.value.kind === 'arbitrary'
        ? candidate.value.value
        : designSystem.theme.resolveValue(candidate.value.value, ['--background-image'])
    if (!value) continue

    let gradient = parseGradient(value)
    if (!gradient) continue

    let clone = cloneCandidate(candidate) as Writable<typeof candidate>
    clone.root = gradient.root
    if (gradient.position !== null) {
      clone.value = { kind: 'arbitrary', dataType: null, value: gradient.position }
    } else if (gradient.defaultValue !== null) {
      clone.value = { kind: 'named', value: gradient.defaultValue, fraction: null }
    } else {
      clone.value = null
    }

    return designSystem.printCandidate(clone)
  }

  return rawCandidate
}

// Parse a gradient that ends in `var(--tw-gradient-stops)`. Everything before
// the stops is the position.
function parseGradient(value: string) {
  let ast = ValueParser.parse(value.trim())
  if (ast.length !== 1 || ast[0].kind !== 'function') return null

  let gradient = GRADIENTS.get(ast[0].value)
  if (!gradient) return null

  let args = ValueParser.toCss(ast[0].nodes).trim()
  let match = /^(?:(.+?)\s*,\s*)?var\(\s*--tw-gradient-stops\s*\)$/s.exec(args)
  if (!match) return null

  return { ...gradient, position: match[1]?.replace(/\s+/g, ' ') ?? null }
}
