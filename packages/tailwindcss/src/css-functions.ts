import { Features } from '.'
import { type AstNode } from './ast'
import type { DesignSystem } from './design-system'
import { withAlpha } from './utilities'
import { dimensions } from './utils/dimensions'
import { segment } from './utils/segment'
import * as ValueParser from './value-parser'
import { walk } from './walk'

type FunctionResult = {
  value: string
  dependency: string | null
}

const CSS_FUNCTIONS: Record<
  string,
  (designSystem: DesignSystem, source: AstNode, ...args: string[]) => FunctionResult
> = {
  '--alpha': alpha,
  '--spacing': spacing,
  '--theme': theme,
  theme: legacyTheme,
}

function normalizeThemeDependency(path: string): string | null {
  let lastSlash = path.lastIndexOf('/')
  if (lastSlash !== -1) {
    path = path.slice(0, lastSlash)
  }
  path = path.trim()
  return path || null
}

function alpha(
  _designSystem: DesignSystem,
  _source: AstNode,
  value: string,
  ...rest: string[]
): FunctionResult {
  let [color, alpha] = segment(value, '/').map((v) => v.trim())

  if (!color || !alpha) {
    throw new Error(
      `The --alpha(…) function requires a color and an alpha value, e.g.: \`--alpha(${color || 'var(--my-color)'} / ${alpha || '50%'})\``,
    )
  }

  if (rest.length > 0) {
    throw new Error(
      `The --alpha(…) function only accepts one argument, e.g.: \`--alpha(${color || 'var(--my-color)'} / ${alpha || '50%'})\``,
    )
  }

  return { value: withAlpha(color, alpha), dependency: null }
}

function spacing(
  designSystem: DesignSystem,
  _source: AstNode,
  value: string,
  ...rest: string[]
): FunctionResult {
  if (!value) {
    throw new Error(`The --spacing(…) function requires an argument, but received none.`)
  }

  if (rest.length > 0) {
    throw new Error(
      `The --spacing(…) function only accepts a single argument, but received ${rest.length + 1}.`,
    )
  }

  let multiplier = designSystem.theme.resolve(null, ['--spacing'])
  if (!multiplier) {
    throw new Error(
      'The --spacing(…) function requires that the `--spacing` theme variable exists, but it was not found.',
    )
  }

  // Optimization:
  //
  // - We know that at this point the `--spacing` value must be set.
  // - We know that `--spacing` must be set to a `<length>` unit, such as `0.25rem`
  // - We can assume that the `--spacing` value is not set to a `0`-like value.
  //   Otherwise `p-<anything>` would calculate as `0` which wouldn't make sense.
  //
  // - That means that a value of `0` can be replaced by `0px`. It's important
  //   to keep the unit so the value stays a `<length>`, e.g. when assigned to
  //   a custom property and later used inside `calc(…)`.
  // - That means that a value of `1` can be replaced by `multiplier`
  let valueDimension = dimensions.get(value)
  if (valueDimension) {
    if (valueDimension[0] === 0) return { value: '0px', dependency: null }
    if (valueDimension[0] === 1) return { value: multiplier, dependency: '--spacing' }
  }

  // No known optimizations available, use full calculation
  return { value: `calc(${multiplier} * ${value})`, dependency: '--spacing' }
}

function theme(
  designSystem: DesignSystem,
  source: AstNode,
  path: string,
  ...fallback: string[]
): FunctionResult {
  if (!path.startsWith('--')) {
    throw new Error(`The --theme(…) function can only be used with CSS variables from your theme.`)
  }

  let inline = false

  // Handle `--theme(… inline)` to force inline resolution
  if (path.endsWith(' inline')) {
    inline = true
    path = path.slice(0, -7)
  }

  // If the `--theme(…)` function is used within an at-rule (e.g. `@media (width >= --theme(…)))`,
  // we have to always inline the result since CSS does not support CSS variables in these positions
  if (source.kind === 'at-rule') {
    inline = true
  }

  let dependency = normalizeThemeDependency(path)
  let resolvedValue = designSystem.resolveThemeValue(path, inline)

  if (!resolvedValue) {
    if (fallback.length > 0) return { value: fallback.join(', '), dependency: null }
    throw new Error(
      `Could not resolve value for theme function: \`theme(${path})\`. Consider checking if the variable name is correct or provide a fallback value to silence this error.`,
    )
  }

  if (fallback.length === 0) {
    return { value: resolvedValue, dependency }
  }

  let joinedFallback = fallback.join(', ')
  if (joinedFallback === 'initial') return { value: resolvedValue, dependency }

  // When the resolved value returns `initial`, resolve with the fallback value
  if (resolvedValue === 'initial') return { value: joinedFallback, dependency: null }

  // Inject the fallback of a `--theme(…)` function into the fallback of a referenced `--theme(…)`
  // function or `var(…)` declaration. If the referenced function already defines a fallback, we use
  // a potential fallback value of `initial` in the referenced function to determine if we should
  // inject the fallback value of the caller. If that's not the case, we keep the fallback as-is
  // (this is needed for theme variables in reference-mode).
  if (
    resolvedValue.startsWith('var(') ||
    resolvedValue.startsWith('theme(') ||
    resolvedValue.startsWith('--theme(')
  ) {
    let valueAst = ValueParser.parse(resolvedValue)
    injectFallbackForInitialFallback(valueAst, joinedFallback)
    return { value: ValueParser.toCss(valueAst), dependency }
  }

  return { value: resolvedValue, dependency }
}

function legacyTheme(
  designSystem: DesignSystem,
  _source: AstNode,
  path: string,
  ...fallback: string[]
): FunctionResult {
  path = eventuallyUnquote(path)

  let dependency = normalizeThemeDependency(path)
  let resolvedValue = designSystem.resolveThemeValue(path)

  if (!resolvedValue && fallback.length > 0) {
    return { value: fallback.join(', '), dependency: null }
  }

  if (!resolvedValue) {
    throw new Error(
      `Could not resolve value for theme function: \`theme(${path})\`. Consider checking if the path is correct or provide a fallback value to silence this error.`,
    )
  }

  return { value: resolvedValue, dependency }
}

export const THEME_FUNCTION_INVOCATION = new RegExp(
  Object.keys(CSS_FUNCTIONS)
    .map((x) => `${x}\\(`)
    .join('|'),
)

export function substituteFunctions(ast: AstNode[], designSystem: DesignSystem) {
  let features = Features.None
  walk(ast, (node) => {
    // Find all declaration values
    if (node.kind === 'declaration' && node.value && THEME_FUNCTION_INVOCATION.test(node.value)) {
      features |= Features.ThemeFunction
      node.value = substituteFunctionsInValue(node.value, node, designSystem)
      return
    }

    // Find at-rules rules
    if (node.kind === 'at-rule') {
      if (
        (node.name === '@media' ||
          node.name === '@custom-media' ||
          node.name === '@container' ||
          node.name === '@supports') &&
        THEME_FUNCTION_INVOCATION.test(node.params)
      ) {
        features |= Features.ThemeFunction
        node.params = substituteFunctionsInValue(node.params, node, designSystem)
      }
    }
  })
  return features
}

export function substituteFunctionsInValue(
  value: string,
  source: AstNode,
  designSystem: DesignSystem,
): string {
  let ast = ValueParser.parse(value)
  substituteFunctionsInNodes(ast, source, designSystem, new Set())
  return ValueParser.toCss(ast)
}

// Track active theme dependencies along the current expansion stack so cycles
// fail cleanly while sibling/diamond references to the same key still resolve.
function substituteFunctionsInNodes(
  nodes: ValueParser.ValueAstNode[],
  source: AstNode,
  designSystem: DesignSystem,
  active: Set<string>,
): void {
  for (let i = 0; i < nodes.length; i++) {
    let node = nodes[i]
    if (node.kind !== 'function') continue

    if (node.value in CSS_FUNCTIONS) {
      let args = segment(ValueParser.toCss(node.nodes).trim(), ',').map((x) => x.trim())
      let { value: result, dependency } = CSS_FUNCTIONS[node.value as keyof typeof CSS_FUNCTIONS](
        designSystem,
        source,
        ...args,
      )

      if (dependency !== null && active.has(dependency)) {
        let path = Array.from(active)
        let cycle = [...path.slice(path.indexOf(dependency)), dependency].join(' -> ')
        throw new Error(`Circular dependency detected in theme functions: ${cycle}`)
      }

      let replacement = ValueParser.parse(result)

      if (dependency !== null) {
        active.add(dependency)
        try {
          substituteFunctionsInNodes(replacement, source, designSystem, active)
        } finally {
          active.delete(dependency)
        }
      } else {
        substituteFunctionsInNodes(replacement, source, designSystem, active)
      }

      nodes.splice(i, 1, ...replacement)
      i += replacement.length - 1
      continue
    }

    substituteFunctionsInNodes(node.nodes, source, designSystem, active)
  }
}

function eventuallyUnquote(value: string) {
  if (value[0] !== "'" && value[0] !== '"') return value

  let unquoted = ''
  let quoteChar = value[0]
  for (let i = 1; i < value.length - 1; i++) {
    let currentChar = value[i]
    let nextChar = value[i + 1]

    if (currentChar === '\\' && (nextChar === quoteChar || nextChar === '\\')) {
      unquoted += nextChar
      i++
    } else {
      unquoted += currentChar
    }
  }

  return unquoted
}

function injectFallbackForInitialFallback(ast: ValueParser.ValueAstNode[], fallback: string): void {
  walk(ast, (node) => {
    if (node.kind !== 'function') return
    if (node.value !== 'var' && node.value !== 'theme' && node.value !== '--theme') return

    if (node.nodes.length === 1) {
      node.nodes.push({
        kind: 'word',
        value: `, ${fallback}`,
      })
    } else {
      let lastNode = node.nodes[node.nodes.length - 1]
      if (lastNode.kind === 'word' && lastNode.value === 'initial') {
        lastNode.value = fallback
      }
    }
  })
}
