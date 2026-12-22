import { substituteAtApply } from './apply'
import { atRule, decl, styleRule, toCss, type AstNode, type Declaration } from './ast'
import * as AttributeSelectorParser from './attribute-selector-parser'
import {
  cloneCandidate,
  cloneVariant,
  printArbitraryValue,
  printModifier,
  type Candidate,
  type CandidateModifier,
  type NamedUtilityValue,
  type Variant,
} from './candidate'
import { canonicalizeCalcExpressionsAst } from './canonicalize-calc-expressions'
import { keyPathToCssProperty } from './compat/apply-config-to-theme'
import { compileBaseUtility } from './compile'
import { constantFoldDeclaration, constantFoldDeclarationAst } from './constant-fold-declaration'
import { substituteFunctions, THEME_FUNCTION_INVOCATION } from './css-functions'
import type { DesignSystem as BaseDesignSystem } from './design-system'
import { CompileAstFlags } from './design-system'
import { expandDeclaration } from './expand-declaration'
import * as SelectorParser from './selector-parser'
import { ThemeOptions } from './theme'
import type { Writable } from './types'
import { propertiesIn } from './utilities'
import { UtilityIndex, withExpansions, type UtilityGroup } from './utility-index'
import { DefaultMap } from './utils/default-map'
import { dimensions } from './utils/dimensions'
import { isPositiveInteger, isValidSpacingMultiplier } from './utils/infer-data-type'
import { replaceObject } from './utils/replace-object'
import { segment } from './utils/segment'
import { toKeyPath } from './utils/to-key-path'
import * as ValueParser from './value-parser'
import { walk, WalkAction } from './walk'

export interface CanonicalizeOptions {
  /**
   * The root font size in pixels. If provided, `rem` values will be normalized
   * to `px` values.
   *
   * E.g.: `mt-[16px]` with `rem: 16` will become `mt-4` (assuming `--spacing: 0.25rem`).
   */
  rem?: number

  /**
   * Whether to collapse multiple utilities into a single utility if possible.
   *
   * E.g.: `mt-2 mr-2 mb-2 ml-2` → `m-2`
   */
  collapse?: boolean

  /**
   * Whether to convert between logical and physical properties when collapsing
   * utilities.
   *
   * E.g.: `mr-2 ml-2` → `mx-2`
   */
  logicalToPhysical?: boolean
}

enum Features {
  /**
   * No features enabled (default)
   */
  None = 0,

  /**
   * Collapse multiple utilities into a single utility if possible.
   */
  CollapseUtilities = 1 << 0,
}

interface InternalCanonicalizeOptions {
  features: Features
  designSystem: DesignSystem
  signatureOptions: SignatureOptions
}

type RemValue = number | null

interface DesignSystem extends BaseDesignSystem {
  storage: {
    [SIGNATURE_OPTIONS_KEY]: DefaultMap<RemValue, DefaultMap<SignatureFeatures, SignatureOptions>>
    [COMPARE_CANDIDATES_KEY]: DefaultMap<
      SignatureOptions,
      (a: Candidate | string, b: Candidate | string) => boolean
    >
    [INTERNAL_OPTIONS_KEY]: DefaultMap<
      SignatureOptions,
      DefaultMap<Features, InternalCanonicalizeOptions>
    >
    [CANONICALIZE_CANDIDATE_KEY]: DefaultMap<
      InternalCanonicalizeOptions,
      DefaultMap<string, string>
    >
    [CANONICALIZE_VARIANT_KEY]: DefaultMap<
      InternalCanonicalizeOptions,
      DefaultMap<Variant, Variant[]>
    >
    [CANONICALIZE_UTILITY_KEY]: DefaultMap<InternalCanonicalizeOptions, DefaultMap<string, string>>
    [CONVERTER_KEY]: (input: string, options?: Convert) => [string, CandidateModifier | null]
    [SPACING_KEY]: DefaultMap<string, number | null> | null
    [UTILITY_SIGNATURE_KEY]: DefaultMap<SignatureOptions, DefaultMap<string, string | symbol>>
    [SIGNATURE_DECLARATIONS_KEY]: DefaultMap<
      SignatureOptions,
      DefaultMap<string, SignatureDeclarations | null>
    >
    [UTILITY_OUTLINE_KEY]: DefaultMap<SignatureOptions, DefaultMap<string, UtilityOutline>>
    [DECLARATION_VALUE_KEY]: DefaultMap<
      SignatureOptions,
      DefaultMap<string, { value: string; themeVariables: string[] }>
    >
    [UTILITY_THEME_VARIABLES_KEY]: DefaultMap<SignatureOptions, DefaultMap<string, string[] | null>>
    [UTILITY_INDEX_KEY]: UtilityIndex
    [CLASS_LIST_ENTRIES_KEY]: DefaultMap<
      SignatureOptions,
      DefaultMap<UtilityGroup, ClassListEntries>
    >
    [PRE_COMPUTED_UTILITIES_KEY]: DefaultMap<SignatureOptions, DefaultMap<string, string[]>>
    [VARIANT_SIGNATURE_KEY]: DefaultMap<RemValue, DefaultMap<string, string | symbol>>
    [PRE_COMPUTED_VARIANTS_KEY]: DefaultMap<RemValue, DefaultMap<string, string[]>>
  }
}

export function prepareDesignSystemStorage(
  baseDesignSystem: BaseDesignSystem,
  options?: CanonicalizeOptions,
): DesignSystem {
  let designSystem = baseDesignSystem as DesignSystem

  designSystem.storage[SIGNATURE_OPTIONS_KEY] ??= createSignatureOptionsCache()
  designSystem.storage[INTERNAL_OPTIONS_KEY] ??= createInternalOptionsCache(designSystem)
  designSystem.storage[CANONICALIZE_CANDIDATE_KEY] ??= createCanonicalizeCandidateCache()
  designSystem.storage[CANONICALIZE_VARIANT_KEY] ??= createCanonicalizeVariantCache()
  designSystem.storage[CANONICALIZE_UTILITY_KEY] ??= createCanonicalizeUtilityCache()
  designSystem.storage[CONVERTER_KEY] ??= createConverterCache(designSystem)
  designSystem.storage[SPACING_KEY] ??= createSpacingCache(designSystem, options)
  designSystem.storage[DECLARATION_VALUE_KEY] ??= createDeclarationValueCache(designSystem)
  designSystem.storage[UTILITY_OUTLINE_KEY] ??= createUtilityOutlineCache(designSystem)
  designSystem.storage[UTILITY_SIGNATURE_KEY] ??= createUtilitySignatureCache(designSystem)
  designSystem.storage[SIGNATURE_DECLARATIONS_KEY] ??=
    createSignatureDeclarationsCache(designSystem)
  designSystem.storage[UTILITY_THEME_VARIABLES_KEY] ??=
    createUtilityThemeVariablesCache(designSystem)
  designSystem.storage[UTILITY_INDEX_KEY] ??= new UtilityIndex(designSystem)
  designSystem.storage[CLASS_LIST_ENTRIES_KEY] ??= createClassListEntriesCache(designSystem)
  designSystem.storage[PRE_COMPUTED_UTILITIES_KEY] ??= createPreComputedUtilitiesCache(designSystem)
  designSystem.storage[VARIANT_SIGNATURE_KEY] ??= createVariantSignatureCache(designSystem)
  designSystem.storage[PRE_COMPUTED_VARIANTS_KEY] ??= createPreComputedVariantsCache(designSystem)
  designSystem.storage[COMPARE_CANDIDATES_KEY] ??= createSignatureComparison(designSystem)

  return designSystem
}

const SIGNATURE_OPTIONS_KEY = Symbol()
function createSignatureOptionsCache(): DesignSystem['storage'][typeof SIGNATURE_OPTIONS_KEY] {
  return new DefaultMap((rem: number | null) => {
    return new DefaultMap((features: SignatureFeatures) => {
      return { rem, features } satisfies SignatureOptions
    })
  })
}

const COMPARE_CANDIDATES_KEY = Symbol()
function createSignatureComparison(designSystem: DesignSystem) {
  return new DefaultMap((options: SignatureOptions) => {
    let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options)
    let signatureDeclarations = designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(options)
    let outlines = designSystem.storage[UTILITY_OUTLINE_KEY].get(options)

    return function hasSameSignature(a: Candidate | string, b: Candidate | string): boolean {
      let aCandidateString = typeof a === 'string' ? a : designSystem.printCandidate(a)
      let aSignature = signatures.get(aCandidateString)
      if (typeof aSignature !== 'string') return false

      let bCandidateString = typeof b === 'string' ? b : designSystem.printCandidate(b)

      // Computing a signature is slow, comparing the outline is not
      let declarations = signatureDeclarations.get(aCandidateString)
      if (!declarations || !couldMatch(outlines.get(bCandidateString), declarations)) return false

      let bSignature = signatures.get(bCandidateString)
      if (typeof bSignature !== 'string') return false

      return aSignature === bSignature
    }
  })
}

export function createSignatureOptions(
  baseDesignSystem: BaseDesignSystem,
  options?: CanonicalizeOptions,
): SignatureOptions {
  let features = SignatureFeatures.None
  if (options?.collapse) features |= SignatureFeatures.ExpandProperties
  if (options?.logicalToPhysical) features |= SignatureFeatures.LogicalToPhysical

  let designSystem = prepareDesignSystemStorage(baseDesignSystem, options)

  return designSystem.storage[SIGNATURE_OPTIONS_KEY].get(options?.rem ?? null).get(features)
}

const INTERNAL_OPTIONS_KEY = Symbol()
function createInternalOptionsCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof INTERNAL_OPTIONS_KEY] {
  return new DefaultMap((signatureOptions: SignatureOptions) => {
    return new DefaultMap((features: Features) => {
      return { features, designSystem, signatureOptions } satisfies InternalCanonicalizeOptions
    })
  })
}

function createCanonicalizeOptions(
  baseDesignSystem: BaseDesignSystem,
  signatureOptions: SignatureOptions,
  options?: CanonicalizeOptions,
) {
  let features = Features.None
  if (options?.collapse) features |= Features.CollapseUtilities

  let designSystem = prepareDesignSystemStorage(baseDesignSystem)

  return designSystem.storage[INTERNAL_OPTIONS_KEY].get(signatureOptions).get(features)
}

export function canonicalizeCandidates(
  baseDesignSystem: BaseDesignSystem,
  candidates: string[],
  options?: CanonicalizeOptions,
): string[] {
  let signatureOptions = createSignatureOptions(baseDesignSystem, options)
  let canonicalizeOptions = createCanonicalizeOptions(baseDesignSystem, signatureOptions, options)

  let designSystem = prepareDesignSystemStorage(baseDesignSystem)

  let result = new Set<string>()
  let cache = designSystem.storage[CANONICALIZE_CANDIDATE_KEY].get(canonicalizeOptions)
  for (let candidate of candidates) {
    result.add(cache.get(candidate))
  }

  return result.size <= 1 || !(canonicalizeOptions.features & Features.CollapseUtilities)
    ? Array.from(result)
    : collapseCandidates(canonicalizeOptions, Array.from(result))
}

function collapseCandidates(options: InternalCanonicalizeOptions, candidates: string[]): string[] {
  let designSystem = options.designSystem

  // To keep things simple, we group candidates such that we only collapse
  // candidates with the same variants and important modifier together.
  let groups = new DefaultMap((_before: string) => {
    return new DefaultMap((_after: string) => {
      return new Set<string>()
    })
  })

  let prefix = options.designSystem.theme.prefix ? `${options.designSystem.theme.prefix}:` : ''

  for (let candidate of candidates) {
    let variants = segment(candidate, ':')
    let utility = variants.pop()!

    let important = utility.endsWith('!')
    if (important) {
      utility = utility.slice(0, -1)
    }

    let before = variants.length > 0 ? `${variants.join(':')}:` : ''
    let after = important ? '!' : ''

    // Group by variants and important flag
    groups.get(before).get(after).add(`${prefix}${utility}`)
  }

  let result = new Set<string>()
  for (let [before, group] of groups.entries()) {
    for (let [after, candidates] of group.entries()) {
      for (let candidate of collapseGroup(Array.from(candidates))) {
        // Drop the prefix if we had one, because the prefix is already there as
        // part of the variants.
        if (prefix && candidate.startsWith(prefix)) {
          candidate = candidate.slice(prefix.length)
        }

        result.add(`${before}${candidate}${after}`)
      }
    }
  }

  return Array.from(result)

  function findPossibleReplacements(
    candidates: string[],
    candidateProperties: Set<string>[],
    extraUtilities: Set<string>,
  ) {
    let index = designSystem.storage[UTILITY_INDEX_KEY]
    let classListEntries = designSystem.storage[CLASS_LIST_ENTRIES_KEY].get(
      options.signatureOptions,
    )
    let signatureDeclarations = designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(
      options.signatureOptions,
    )

    let result = candidates.map(() => new Set<PossibleReplacement>())

    // A replacement can only ever have the same signature as a combination of
    // candidates if every property it sets is also set by one of the
    // candidates in that combination.
    //
    // Dropping the other replacements up front is important for performance:
    // some utilities set a lot of properties (e.g.: `sr-only`, or a project
    // `@utility` used as a component class). Without this step they link
    // almost every candidate to every other candidate, and since we try every
    // combination of linked candidates, the work doubles with every candidate
    // in such a group.
    //
    // E.g.: `relative` and `mt-1` are both covered by `sr-only` (it sets
    // `position` and `margin-top`), but `sr-only` also sets properties like
    // `clip-path` that none of the candidates set, so it can never be a valid
    // replacement and should not link them.
    function addIfPossible(replacement: PossibleReplacement) {
      let covered = new Set<string>()
      let replaceable: number[] = []
      for (let [idx, properties] of candidateProperties.entries()) {
        if (properties.size === 0 || !isSubset(properties, replacement.properties)) continue
        replaceable.push(idx)
        for (let property of properties) covered.add(property)
      }

      if (replaceable.length < 2 || !isSubset(replacement.properties, covered)) return
      for (let idx of replaceable) result[idx].add(replacement)
    }

    let groups = index.groupsThatCanReplaceMultiple(candidateProperties.filter((x) => x.size > 0))
    if (groups.length === 0 && extraUtilities.size === candidates.length) return result

    for (let group of groups) {
      for (let properties of classListEntries.get(group).propertySets) {
        addIfPossible({ utility: null, properties })
      }
    }

    // E.g.: `m-[3px]` could replace `mt-[3px]`
    let roots = groups.filter((group) => group.kind === 'functional').map((group) => group.root)
    for (let [idx, candidate] of candidates.entries()) {
      if (candidateProperties[idx].size === 0) continue
      let suffix = suffixAfterRoot(designSystem, candidate)
      if (suffix === null) continue
      for (let root of [...roots, ...index.rootsOfLongerNames(suffix.slice(1))]) {
        extraUtilities.add(`${prefix}${root}${suffix}`)
      }
    }

    for (let utility of extraUtilities) {
      let declarations = signatureDeclarations.get(utility)
      if (declarations === null) continue
      addIfPossible({ utility, properties: new Set(declarations.keys()) })
    }

    return result
  }

  function collapseGroup(candidates: string[]) {
    let signatureOptions = options.signatureOptions
    let themeVariables = designSystem.storage[UTILITY_THEME_VARIABLES_KEY].get(signatureOptions)
    let utilities = designSystem.storage[PRE_COMPUTED_UTILITIES_KEY].get(signatureOptions)
    let index = designSystem.storage[UTILITY_INDEX_KEY]
    let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(signatureOptions)
    let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(signatureOptions)
    let signatureDeclarations =
      designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(signatureOptions)

    let utilitiesMissingFromClassList = new Set(candidates)
    let addUtility = (utility: string) => utilitiesMissingFromClassList.add(`${prefix}${utility}`)

    // For each candidate, compute the used properties and values. E.g.: `mt-1` → `margin-top` → `0.25rem`
    //
    // NOTE: Currently assuming we are dealing with static utilities only. This
    // will change the moment we have `@utility` for most built-ins.
    let candidatePropertiesValues = candidates.map(
      (candidate): SignatureDeclarations => signatureDeclarations.get(candidate) ?? new Map(),
    )

    // Hard-coded optimization: if any candidate sets `line-height` and another
    // candidate sets `font-size`, we pre-compute the `text-*` utilities with
    // this line-height to try and collapse to those combined values.
    //
    // E.g.: `text-sm [line-height:28px]` → `text-sm/7`. This doesn't apply to
    // `leading-*`, because it also sets `--tw-leading`. See
    // `TW_VARIABLE_PROPERTIES`.
    if (candidatePropertiesValues.some((x) => x.has('line-height'))) {
      let fontSizeNames = designSystem.theme.keysInNamespaces(['--text'])
      if (fontSizeNames.length > 0) {
        let interestingLineHeights = new Set<string | number>()
        let seenLineHeights = new Set<string>()
        for (let pairs of candidatePropertiesValues) {
          if (!pairs.has('line-height')) continue

          for (let lineHeight of pairs.get('line-height')!) {
            if (seenLineHeights.has(lineHeight)) continue
            seenLineHeights.add(lineHeight)

            let bareValue = designSystem.storage[SPACING_KEY]?.get(lineHeight) ?? null
            if (bareValue !== null) {
              if (isValidSpacingMultiplier(bareValue)) {
                interestingLineHeights.add(bareValue)

                for (let name of fontSizeNames) {
                  addUtility(`text-${name}/${bareValue}`)
                }
              } else {
                interestingLineHeights.add(lineHeight)

                for (let name of fontSizeNames) {
                  addUtility(`text-${name}/[${lineHeight}]`)
                }
              }
            }
          }
        }

        let seenFontSizes = new Set<string>()
        for (let pairs of candidatePropertiesValues) {
          if (!pairs.has('font-size')) continue

          for (let fontSize of pairs.get('font-size')!) {
            if (seenFontSizes.has(fontSize)) continue
            seenFontSizes.add(fontSize)

            for (let lineHeight of interestingLineHeights) {
              if (isValidSpacingMultiplier(lineHeight)) {
                addUtility(`text-[${fontSize}]/${lineHeight}`)
              } else {
                addUtility(`text-[${fontSize}]/[${lineHeight}]`)
              }
            }
          }
        }
      }
    }

    let otherUtilities = findPossibleReplacements(
      candidates,
      candidatePropertiesValues.map((propertyValues) => new Set(propertyValues.keys())),
      utilitiesMissingFromClassList,
    )

    // Link each candidate that could be linked via another utility
    // (intersection). This way we can reduce the amount of required combinations.
    //
    // E.g.: `mt-1` and `mb-1` can be linked via `my-1`.
    //
    // Candidates that cannot be linked won't be able to be collapsed.
    // E.g.: `mt-1` and `text-red-500` cannot be collapsed because there is no 3rd
    // utility with overlapping property/value combinations.
    let linked = new DefaultMap<number, Set<number>>((key) => new Set<number>([key]))
    for (let i = 0; i < otherUtilities.length; i++) {
      let current = otherUtilities[i]
      for (let j = i + 1; j < otherUtilities.length; j++) {
        let other = otherUtilities[j]

        for (let replacement of current) {
          if (other.has(replacement)) {
            linked.get(i).add(j)
            linked.get(j).add(i)

            // The moment we find a link, we can stop comparing and move on to the
            // next candidate. This will safe us some time
            break
          }
        }
      }
    }

    // Not a single candidate can be linked to another one, nothing left to do
    if (linked.size === 0) return candidates

    // Each candidate index will now have a set of other candidate indexes as
    // its value. Let's make the lists unique combinations so that we can
    // iterate over them.
    let uniqueCombinations = new DefaultMap((key: string) => key.split(',').map(Number))
    for (let group of linked.values()) {
      let sorted = Array.from(group).sort((a, b) => a - b)
      uniqueCombinations.get(sorted.join(','))
    }

    // The position of each candidate in the CSS, the last one wins. Skip the
    // candidates that throw, e.g. when a plugin utility with the same name
    // throws for this value. Positions are only comparable within one call, so
    // compute them once for all the other candidates.
    let orderable: string[] = []
    for (let idx of linked.keys()) {
      try {
        compileWithoutThemeInline(designSystem, candidates[idx])
        designSystem.getClassOrder([candidates[idx]])
        orderable.push(candidates[idx])
      } catch {}
    }
    let classOrder = new Map(designSystem.getClassOrder(orderable))
    function compareOrder(a: bigint | null, z: bigint | null) {
      if (a === z) return 0
      if (a === null) return 1
      if (z === null) return -1
      return a < z ? -1 : 1
    }

    // Let's try to actually collapse them now.
    let result = new Set<string>(candidates)
    let drop = new Set<string>()

    for (let idxs of uniqueCombinations.values()) {
      for (let combo of combinations(idxs)) {
        if (combo.some((idx) => drop.has(candidates[idx]))) continue // Skip already dropped items

        let potentialReplacements = combo.flatMap((idx) => otherUtilities[idx]).reduce(intersection)

        // Computing the signature of the combination is expensive, so skip it
        // when there is nothing to compare it against.
        if (potentialReplacements.size === 0) continue

        let collapsed = combo
          .map((idx) => candidates[idx])
          .sort((a, z) => a.localeCompare(z)) // Sort to increase cache hits
          .join(' ')

        // Try the candidates in the combo first, the one that wins in the CSS
        // first. Another utility can have the same signature only because its
        // theme value matches by default, e.g. when one of the variables is
        // overridden in `.dark`.
        let sortedCombo = combo
          .map((idx) => candidates[idx])
          .sort((a, z) => compareOrder(classOrder.get(z) ?? null, classOrder.get(a) ?? null))

        let otherReplacements = new Set(
          utilities.get(collapsed).map((utility) => `${prefix}${utility}`),
        )
        for (let { utility } of potentialReplacements) {
          if (utility !== null) otherReplacements.add(utility)
        }

        let isSafeReplacement = (replacement: string) =>
          hasSameSignature(collapsed, replacement) &&
          !isRedundantNegative(replacement.slice(prefix.length), signatures) &&
          // The signatures can also be equal because different theme variables
          // have the same value by default. E.g.: `mt-card mb-card` and `my-4`
          // are both `1rem`, but `my-4` uses `--spacing` instead of
          // `--spacing-card`.
          usesSameThemeVariables(themeVariables.get(collapsed), themeVariables.get(replacement))

        let replacement =
          sortedCombo.find(isSafeReplacement) ??
          index.firstInClassList(Array.from(otherReplacements).filter(isSafeReplacement), prefix)

        if (replacement !== undefined) {
          // Use the replacement
          result.add(replacement)

          // We can replace all items in the combo with the replacement. If the
          // replacement is already part of the combo, keep that one around.
          for (let item of combo) {
            if (candidates[item] !== replacement) {
              drop.add(candidates[item])
            }
          }
        }
      }
    }

    for (let item of drop) {
      result.delete(item)
    }

    return Array.from(result)
  }
}

// Whether a replacement uses the same theme variables as the candidates it
// replaces, for each declaration of their (equal) signatures. A declaration
// without theme variables can be replaced by one with theme variables, the same
// way `[width:16px] [height:16px]` becomes `size-4`.
function usesSameThemeVariables(candidates: string[] | null, replacement: string[] | null) {
  if (candidates === null || replacement === null) return false
  if (candidates.length !== replacement.length) return false

  return candidates.every((variables, idx) => variables === '' || variables === replacement[idx])
}

const CANONICALIZE_CANDIDATE_KEY = Symbol()
function createCanonicalizeCandidateCache(): DesignSystem['storage'][typeof CANONICALIZE_CANDIDATE_KEY] {
  return new DefaultMap((options: InternalCanonicalizeOptions) => {
    let ds = options.designSystem
    let prefix = ds.theme.prefix ? `${ds.theme.prefix}:` : ''
    let variantCache = ds.storage[CANONICALIZE_VARIANT_KEY].get(options)
    let utilityCache = ds.storage[CANONICALIZE_UTILITY_KEY].get(options)

    return new DefaultMap<string, string>((rawCandidate: string, self) => {
      // Replace escapes that are not needed first. We do this before parsing,
      // because a candidate with an escape in a function name, like
      // `bg-[u\72l('a.png')]`, might not parse at all.
      let normalized = normalizeEscapes(rawCandidate)
      if (normalized !== rawCandidate && ds.parseCandidate(normalized).length > 0) {
        return self.get(normalized)
      }

      for (let candidate of ds.parseCandidate(rawCandidate)) {
        let variants = candidate.variants
          .slice()
          .reverse()
          .flatMap((variant) => variantCache.get(variant))
        let important = candidate.important

        // Canonicalize the base candidate (utility), and re-attach the variants
        // and important flag afterwards. This way we can maximize cache hits for
        // the base candidate and each individual variant.
        if (important || variants.length > 0) {
          let canonicalizedUtility = self.get(
            ds.printCandidate({ ...candidate, variants: [], important: false }),
          )

          // Rebuild the final candidate
          let result = canonicalizedUtility

          // Remove the prefix if there are variants, because the variants exist
          // between the prefix and the base candidate.
          if (ds.theme.prefix !== null && variants.length > 0) {
            result = result.slice(prefix.length)
          }

          // Re-attach the variants
          if (variants.length > 0) {
            result = `${variants.map((v) => ds.printVariant(v)).join(':')}:${result}`
          }

          // Re-attach the important flag
          if (important) {
            result += '!'
          }

          // Re-attach the prefix if there were variants
          if (ds.theme.prefix !== null && variants.length > 0) {
            result = `${prefix}${result}`
          }

          return result
        }

        // We are guaranteed to have no variants and no important flag, just the
        // base candidate left to canonicalize.
        let result = utilityCache.get(rawCandidate)
        if (result !== rawCandidate) {
          return result
        }
      }

      return rawCandidate
    })
  })
}

const BACKSLASH = 0x5c
const OPEN_BRACKET = 0x5b
const CLOSE_BRACKET = 0x5d
const OPEN_PAREN = 0x28
const CLOSE_PAREN = 0x29
const DOUBLE_QUOTE = 0x22
const SINGLE_QUOTE = 0x27
const COLON = 0x3a
const EXCLAMATION_MARK = 0x21
const GREATER_THAN = 0x3e
const UNDERSCORE = 0x5f
const DASH = 0x2d

/**
 * Replace CSS escapes in arbitrary values that are not needed with the
 * character that they stand for. E.g.: `bg-[u\72l('a.png')]` becomes
 * `bg-[url('a.png')]`.
 *
 * We only replace escapes of ASCII letters, digits and `-` in a name, and only
 * if the CSS stays the same. We keep:
 *
 * - `\_`, because it is a literal `_` in a candidate.
 * - Escapes in strings, e.g. `content-['\61']`.
 * - Escapes of other characters, e.g. `\,` or `\)`.
 * - Escapes that make a name out of something else. E.g.: `\31 0px` is the
 *   name `10px`, but `10px` is a dimension.
 */
export function normalizeEscapes(input: string): string {
  // Only arbitrary values have escapes that we replace
  if (input.indexOf('\\') === -1 || input.indexOf('[') === -1) return input

  let output = ''

  // The nesting level of `[…]`
  let depth = 0

  // For each function that we are inside of, if `decodeArbitraryValue` keeps
  // an `_` in it as-is, instead of converting it to a space.
  let functions: boolean[] = []

  // If we are inside of the property name of an arbitrary property. It is not
  // decoded, so an `_` in it is not a space either.
  let inPropertyName = false

  // The end of the last name, to find the name of a function.
  let lastName = ''
  let lastNameEnd = -1

  let idx = 0
  while (idx < input.length) {
    let char = input.charCodeAt(idx)

    // Outside of `[…]`, we keep everything as-is.
    if (depth === 0) {
      if (char === BACKSLASH) {
        output += input.slice(idx, idx + 2)
        idx += 2
        continue
      }

      if (char === OPEN_BRACKET) {
        depth = 1
        functions = []

        // An arbitrary property, like `[color:red]`, starts after the variants,
        // and its property name starts with `a-z` or `-`. An escape might
        // become one of them.
        let previous = input.charCodeAt(idx - 1)
        let next = input.charCodeAt(idx + 1)
        inPropertyName =
          (idx === 0 || previous === COLON || previous === EXCLAMATION_MARK) &&
          ((next >= 0x61 && next <= 0x7a) || next === DASH || next === BACKSLASH)
      }

      output += input[idx]
      idx++
      continue
    }

    if (char === BACKSLASH || isNameChar(char)) {
      // If we are not sure that an `_` is a space, then an `_` after a hex
      // escape might not be part of the escape.
      let underscoreIsSpace = !inPropertyName && !functions.includes(true)

      let [name, end] = normalizeName(input, idx, underscoreIsSpace)
      let raw = input.slice(idx, end)

      if (name !== raw && keepName(input, output, raw, name, end)) {
        name = raw
      }

      // A `\` at the end of the input is not an escape.
      if (end === idx) {
        name = input[idx]
        end++
      }

      output += name
      lastName = name
      lastNameEnd = end
      idx = end
      continue
    }

    switch (char) {
      // We keep strings as-is.
      case SINGLE_QUOTE:
      case DOUBLE_QUOTE: {
        let end = idx + 1
        while (end < input.length) {
          let next = input.charCodeAt(end)
          if (next === BACKSLASH) {
            end += 2
            continue
          }

          end++
          if (next === char) break
        }

        output += input.slice(idx, end)
        idx = end
        continue
      }

      case OPEN_BRACKET:
        depth++
        break

      case CLOSE_BRACKET:
        depth--
        break

      // The property name of an arbitrary property ends at the first `:`.
      case COLON:
        inPropertyName = false
        break

      case OPEN_PAREN:
        functions.push(lastNameEnd === idx && keepsUnderscores(lastName))
        break

      case CLOSE_PAREN:
        functions.pop()
        break
    }

    output += input[idx]
    idx++
  }

  return output
}

/**
 * Replace the escapes that are not needed in the name at `start`. Returns the
 * new name, and the end of the name in the input.
 */
function normalizeName(input: string, start: number, underscoreIsSpace: boolean) {
  let output = ''

  // The first two characters of the new name, or a `\` for an escape. They
  // tell us if the name is an identifier, or a number like `10px`.
  let first = -1
  let second = -1

  // If the last escape that we kept is a hex escape without a whitespace after
  // it. A hex digit after it would become part of the escape.
  let openHexEscape = false

  let idx = start
  while (idx < input.length) {
    let char = input.charCodeAt(idx)
    let code = char

    if (char === BACKSLASH) {
      let escapeStart = idx
      let next = input.charCodeAt(idx + 1)
      if (Number.isNaN(next)) break

      let decoded = next
      let isHex = isHexDigit(next)
      let terminated = true
      let certain = true

      if (isHex) {
        // A hex escape has up to 6 hex digits, and one whitespace after them
        // is part of it. An `_` becomes that whitespace later. E.g.: `u\72_l`
        // is `url`.
        let hexEnd = idx + 1
        while (hexEnd < idx + 7 && isHexDigit(input.charCodeAt(hexEnd))) hexEnd++
        decoded = parseInt(input.slice(idx + 1, hexEnd), 16)
        terminated = hexEnd - idx - 1 === 6
        idx = hexEnd

        let after = input.charCodeAt(idx)
        if (isWhitespace(after)) {
          idx++
          terminated = true
        } else if (after === UNDERSCORE) {
          idx++
          terminated = true
          certain = underscoreIsSpace
        }
      } else {
        idx += 2
      }

      let replace = certain && isAsciiNameChar(decoded) && !(openHexEscape && isHexDigit(decoded))

      if (replace) {
        if (first === -1) {
          // A name can't start with a digit, e.g.: `\31 0px` is not `10px`.
          if (isDigit(decoded)) {
            replace = false
          }

          // A name can start with a `-` only if a name character comes after
          // it, e.g.: `\-1` is not `-1`.
          else if (decoded === DASH) {
            let after = input.charCodeAt(idx)
            replace = isLetter(after) || after === DASH || after === BACKSLASH || after >= 0x80
          }
        } else if (!startsIdentifier(first, second === -1 ? decoded : second)) {
          // We are inside of a number, like `1\65 3`. It is `1` with the unit
          // `e3`, but `1e3` is `1000`.
          replace = false
        }
      }

      if (replace) {
        output += String.fromCharCode(decoded)
        code = decoded
        openHexEscape = false
      } else {
        output += input.slice(escapeStart, idx)
        code = BACKSLASH
        openHexEscape = isHex && !terminated
      }
    } else if (isNameChar(char)) {
      output += input[idx]
      openHexEscape = false
      idx++
    } else {
      break
    }

    if (first === -1) first = code
    else if (second === -1) second = code
  }

  return [output, idx] as const
}

/**
 * Determine if we have to keep a name as-is, even though it has escapes that
 * we could replace.
 */
function keepName(input: string, output: string, raw: string, name: string, end: number) {
  // A `-->` and a `<!--` are special tokens in CSS. E.g.: `-\->` is the name
  // `--` and a `>`, but `-->` is a single token. And in `<!--\-`, the `\-` is a
  // name, but in `<!---` the last `-` is not.
  if (name === '--' && input.charCodeAt(end) === GREATER_THAN) return true
  if (name.startsWith('--') && output.endsWith('<!')) return true

  // `decodeArbitraryValue` keeps an `_` as-is in some functions, like
  // `url(…)`, but not in `u\72l(…)`. If the function has an `_` in it, then
  // replacing the escapes would change what it means.
  if (
    input.charCodeAt(end) === OPEN_PAREN &&
    keepsUnderscores(name) &&
    !keepsUnderscores(raw) &&
    hasUnderscoreInFunction(input, end)
  ) {
    return true
  }

  return false
}

/**
 * Determine if `decodeArbitraryValue` might keep an `_` in a function with the
 * given name as-is. E.g. in `url(…)`, `no-repeat_url(…)` or `var(…)`.
 */
function keepsUnderscores(name: string) {
  return name.endsWith('url') || name.endsWith('var') || name.endsWith('theme')
}

/**
 * Determine if the function that starts with the `(` at `idx` has an `_` in
 * it. Also in strings, because `decodeArbitraryValue` converts an `_` in a
 * string too, except in a `url(…)`. E.g.: `u\72l('a_b.png')` is `a b.png`.
 */
function hasUnderscoreInFunction(input: string, idx: number) {
  let depth = 0
  for (; idx < input.length; idx++) {
    let char = input.charCodeAt(idx)

    if (char === BACKSLASH) {
      idx++
    } else if (char === SINGLE_QUOTE || char === DOUBLE_QUOTE) {
      // Skip the string, because a `)` in it does not end the function.
      while (++idx < input.length) {
        let next = input.charCodeAt(idx)
        if (next === BACKSLASH) idx++
        else if (next === UNDERSCORE) return true
        else if (next === char) break
      }
    } else if (char === OPEN_PAREN) {
      depth++
    } else if (char === CLOSE_PAREN) {
      if (--depth === 0) return false
    } else if (char === UNDERSCORE) {
      return true
    }
  }

  return false
}

/**
 * Determine if a name that starts with the given two characters is an
 * identifier, and not a number like `10px` or `-1`. A `\` is an escape.
 */
function startsIdentifier(first: number, second: number) {
  if (first === DASH) {
    return isLetter(second) || second === DASH || second === BACKSLASH || second >= 0x80
  }

  return isLetter(first) || first === BACKSLASH || first >= 0x80
}

function isNameChar(char: number) {
  return isAsciiNameChar(char) || char >= 0x80
}

function isAsciiNameChar(char: number) {
  return isLetter(char) || isDigit(char) || char === DASH
}

function isLetter(char: number) {
  return (char >= 0x61 && char <= 0x7a) || (char >= 0x41 && char <= 0x5a)
}

function isDigit(char: number) {
  return char >= 0x30 && char <= 0x39
}

function isHexDigit(char: number) {
  return isDigit(char) || (char >= 0x61 && char <= 0x66) || (char >= 0x41 && char <= 0x46)
}

function isWhitespace(char: number) {
  return char === 0x20 || char === 0x09 || char === 0x0a || char === 0x0c || char === 0x0d
}

type VariantCanonicalizationFunction = (
  variant: Variant,
  options: InternalCanonicalizeOptions,
) => Variant | Variant[]

const VARIANT_CANONICALIZATIONS: VariantCanonicalizationFunction[] = [
  themeToVarVariant,
  arbitraryValueToBareValueVariant,
  modernizeArbitraryValuesVariant,
  arbitraryVariants,
]

const CANONICALIZE_VARIANT_KEY = Symbol()
function createCanonicalizeVariantCache(): DesignSystem['storage'][typeof CANONICALIZE_VARIANT_KEY] {
  return new DefaultMap((options: InternalCanonicalizeOptions) => {
    return new DefaultMap((variant: Variant): Variant[] => {
      let replacement = [variant]
      for (let fn of VARIANT_CANONICALIZATIONS) {
        for (let current of replacement.splice(0)) {
          // A single variant can result in multiple variants, e.g.:
          // `[&>[data-selected]]:flex` → `*:data-selected:flex`
          let result = fn(cloneVariant(current), options)
          if (Array.isArray(result)) {
            replacement.push(...result)
            continue
          } else {
            replacement.push(result)
          }
        }
      }
      return replacement
    })
  })
}

type UtilityCanonicalizationFunction = (
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
) => Candidate

const UTILITY_CANONICALIZATIONS: UtilityCanonicalizationFunction[] = [
  bgGradientToLinear,
  themeToVarUtility,
  calcToSpacingFunction,
  optimizeArbitraryValueExpressions,
  arbitraryUtilities,
  bareValueUtilities,
  deprecatedUtilities,
  dropUnnecessaryDataTypes,
  arbitraryValueToBareValueUtility,
  optimizeModifier,
]

const CANONICALIZE_UTILITY_KEY = Symbol()
function createCanonicalizeUtilityCache(): DesignSystem['storage'][typeof CANONICALIZE_UTILITY_KEY] {
  return new DefaultMap((options: InternalCanonicalizeOptions) => {
    let designSystem = options.designSystem
    return new DefaultMap((rawCandidate: string): string => {
      for (let readonlyCandidate of designSystem.parseCandidate(rawCandidate)) {
        let replacement = cloneCandidate(readonlyCandidate) as Writable<typeof readonlyCandidate>

        for (let fn of UTILITY_CANONICALIZATIONS) {
          replacement = fn(replacement, options)
        }

        let canonicalizedCandidate = designSystem.printCandidate(replacement)
        if (rawCandidate !== canonicalizedCandidate) {
          return canonicalizedCandidate
        }
      }

      return rawCandidate
    })
  })
}

// ----

const DIRECTIONS = ['t', 'tr', 'r', 'br', 'b', 'bl', 'l', 'tl']
function bgGradientToLinear(candidate: Candidate) {
  if (candidate.kind === 'static' && candidate.root.startsWith('bg-gradient-to-')) {
    let direction = candidate.root.slice(15)

    if (!DIRECTIONS.includes(direction)) {
      return candidate
    }

    candidate.root = `bg-linear-to-${direction}`
    return candidate
  }

  return candidate
}

// ----

const enum Convert {
  All = 0,
  MigrateModifier = 1 << 0,
  MigrateThemeOnly = 1 << 1,
}

function themeToVarUtility(candidate: Candidate, options: InternalCanonicalizeOptions): Candidate {
  let convert = options.designSystem.storage[CONVERTER_KEY]

  if (candidate.kind === 'arbitrary') {
    let [newValue, modifier] = convert(
      candidate.value,
      candidate.modifier === null ? Convert.MigrateModifier : Convert.All,
    )
    if (newValue !== candidate.value) {
      candidate.value = newValue

      if (modifier !== null) {
        candidate.modifier = modifier
      }
    }
  } else if (candidate.kind === 'functional' && candidate.value?.kind === 'arbitrary') {
    let [newValue, modifier] = convert(
      candidate.value.value,
      candidate.modifier === null ? Convert.MigrateModifier : Convert.All,
    )
    if (newValue !== candidate.value.value) {
      candidate.value.value = newValue

      if (modifier !== null) {
        candidate.modifier = modifier
      }
    }
  }

  return candidate
}

function themeToVarVariant(
  variant: Variant,
  options: InternalCanonicalizeOptions,
): Variant | Variant[] {
  let convert = options.designSystem.storage[CONVERTER_KEY]

  let iterator = walkVariants(variant)
  for (let [variant] of iterator) {
    if (variant.kind === 'arbitrary') {
      let [newValue] = convert(variant.selector, Convert.MigrateThemeOnly)
      if (newValue !== variant.selector) {
        variant.selector = newValue
      }
    } else if (variant.kind === 'functional' && variant.value?.kind === 'arbitrary') {
      let [newValue] = convert(variant.value.value, Convert.MigrateThemeOnly)
      if (newValue !== variant.value.value) {
        variant.value.value = newValue
      }
    }
  }

  return variant
}

function calcToSpacingFunction(
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
): Candidate {
  if (candidate.kind === 'arbitrary') {
    candidate.value = spacingCalcToSpacingFunction(candidate.value, options.designSystem)
  } else if (candidate.kind === 'functional' && candidate.value?.kind === 'arbitrary') {
    candidate.value.value = spacingCalcToSpacingFunction(
      candidate.value.value,
      options.designSystem,
    )
  }

  return candidate
}

function spacingCalcToSpacingFunction(input: string, designSystem: DesignSystem) {
  let spacingVariable = designSystem.theme.prefix
    ? `--${designSystem.theme.prefix}-spacing`
    : '--spacing'

  let ast = ValueParser.parse(input)

  walk(ast, (node) => {
    // calc(…)
    if (node.kind !== 'function' || node.value !== 'calc') return

    // calc(var(--spacing) * 2)
    //      --------------       1. function        (var)
    //                    -      2. separator       ( )
    //                     -     3. word            (*)
    //                      -    4. separator       ( )
    //                       -   5. any value, word (2)
    if (node.nodes.length !== 5) return

    // *
    if (node.nodes[2].kind !== 'word' || node.nodes[2].value !== '*') {
      return
    }

    // var(--spacing)
    if (
      node.nodes[0].kind !== 'function' ||
      node.nodes[0].value !== 'var' ||
      node.nodes[0].nodes.length !== 1 ||
      node.nodes[0].nodes[0].kind !== 'word' ||
      node.nodes[0].nodes[0].value !== spacingVariable
    ) {
      return
    }

    return WalkAction.Replace(
      ValueParser.parse(
        `--spacing(${
          ValueParser.toCss([node.nodes[4]]) // Value node
        })`,
      ),
    )
  })

  return ValueParser.toCss(ast)
}

const CONVERTER_KEY = Symbol()
function createConverterCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof CONVERTER_KEY] {
  return createConverter(designSystem)

  function createConverter(designSystem: DesignSystem) {
    function convert(input: string, options = Convert.All): [string, CandidateModifier | null] {
      let ast = ValueParser.parse(input)

      // In some scenarios (e.g.: variants), we can't migrate to `var(…)` if it
      // ends up in the `@media (…)` part. In this case we only have to migrate to
      // the new `theme(…)` notation.
      if (options & Convert.MigrateThemeOnly) {
        return [substituteFunctionsInValue(ast, toTheme), null]
      }

      let themeUsageCount = 0
      let themeModifierCount = 0

      // Analyze AST
      walk(ast, (node) => {
        if (node.kind !== 'function') return
        if (node.value !== 'theme') return

        // We are only interested in the `theme` function
        themeUsageCount += 1

        // Figure out if a modifier is used
        walk(node.nodes, (child) => {
          // If we see a `,`, it means that we have a fallback value
          if (child.kind === 'separator' && child.value.includes(',')) {
            return WalkAction.Stop
          }

          // If we see a `/`, we have a modifier
          else if (child.kind === 'word' && child.value === '/') {
            themeModifierCount += 1
            return WalkAction.Stop
          }

          return WalkAction.Skip
        })
      })

      // No `theme(…)` calls, nothing to do
      if (themeUsageCount === 0) {
        return [input, null]
      }

      // No `theme(…)` with modifiers, we can migrate to `var(…)`
      if (themeModifierCount === 0) {
        return [substituteFunctionsInValue(ast, toVar), null]
      }

      // Multiple modifiers which means that there are multiple `theme(…/…)`
      // values. In this case, we can't convert the modifier to a candidate
      // modifier.
      //
      // We also can't migrate to `var(…)` because that would lose the modifier.
      //
      // Try to convert each `theme(…)` call to the modern syntax.
      if (themeModifierCount > 1) {
        return [substituteFunctionsInValue(ast, toTheme), null]
      }

      // Only a single `theme(…)` with a modifier left, that modifier will be
      // migrated to a candidate modifier.
      let modifier: CandidateModifier | null = null
      let result = substituteFunctionsInValue(ast, (path, fallback) => {
        let parts = segment(path, '/').map((part) => part.trim())

        // Multiple `/` separators, which makes this an invalid path
        if (parts.length > 2) return null

        // The path contains a `/`, which means that there is a modifier such as
        // `theme(colors.red.500/50%)`.
        //
        // Currently, we are assuming that this is only being used for colors,
        // which means that we can typically convert them to a modifier on the
        // candidate itself.
        //
        // If there is more than one node in the AST though, `theme(…)` must not
        // be the whole value so it's not safe to use a modifier instead.
        //
        // E.g.: `inset 0px 1px theme(colors.red.500/50%)` is a shadow, not a color.
        if (ast.length === 1 && parts.length === 2 && options & Convert.MigrateModifier) {
          let [pathPart, modifierPart] = parts

          // 50% -> /50
          if (/^\d+%$/.test(modifierPart)) {
            modifier = toOpacityModifier(Number(modifierPart.slice(0, -1)))
          }

          // .12 -> /12
          // .12345 -> /[12.345%]
          else if (/^0?\.\d+$/.test(modifierPart)) {
            modifier = toOpacityModifier(toPercentage(Number(modifierPart)))
          }

          // Anything else becomes arbitrary
          else {
            modifier = { kind: 'arbitrary', value: modifierPart }
          }

          // Update path to be the first part
          path = pathPart
        }

        return toVar(path, fallback) || toTheme(path, fallback)
      })

      return [result, modifier]
    }

    function toOpacityModifier(percentage: number): CandidateModifier {
      // A named modifier reads from the `--opacity-*` theme values first, e.g.:
      // `--opacity-50: 10%` makes `/50` a 10% opacity. Only use it when it
      // results in the same opacity.
      if (Number.isInteger(percentage)) {
        let opacity = designSystem.theme.resolveValue(`${percentage}`, ['--opacity'])
        if (opacity === null) {
          return { kind: 'named', value: `${percentage}` }
        }

        let themePercentage = opacity.endsWith('%')
          ? Number(opacity.slice(0, -1))
          : toPercentage(Number(opacity))
        if (themePercentage === percentage) {
          return { kind: 'named', value: `${percentage}` }
        }
      }

      return { kind: 'arbitrary', value: `${percentage}%` }
    }

    function toPercentage(value: number) {
      // Round to get rid of floating point noise, e.g.: `.29 * 100` is
      // `28.999999999999996`.
      return Number((value * 100).toFixed(10))
    }

    function pathToVariableName(path: string, shouldPrefix = true) {
      let variable = `--${keyPathToCssProperty(toKeyPath(path))}` as const
      if (!designSystem.theme.get([variable])) return null

      if (shouldPrefix && designSystem.theme.prefix) {
        return `--${designSystem.theme.prefix}-${variable.slice(2)}`
      }

      return variable
    }

    function toVar(path: string, fallback?: string) {
      let variable = pathToVariableName(path)
      if (variable) return fallback ? `var(${variable}, ${fallback})` : `var(${variable})`

      let keyPath = toKeyPath(path)
      if (keyPath[0] === 'spacing' && designSystem.theme.get(['--spacing'])) {
        let multiplier = keyPath[1]
        if (!isValidSpacingMultiplier(multiplier)) return null

        return `--spacing(${multiplier})`
      }

      return null
    }

    function toTheme(path: string, fallback?: string) {
      let parts = segment(path, '/').map((part) => part.trim())
      path = parts.shift()!

      let variable = pathToVariableName(path, false)
      if (!variable) return null

      let modifier = parts.length > 0 ? `/${parts.join('/')}` : ''
      return fallback
        ? `--theme(${variable}${modifier}, ${fallback})`
        : `--theme(${variable}${modifier})`
    }

    return convert
  }
}

function substituteFunctionsInValue(
  ast: ValueParser.ValueAstNode[],
  handle: (value: string, fallback?: string) => string | null,
) {
  walk(ast, (node, ctx) => {
    if (node.kind === 'function' && node.value === 'theme') {
      if (node.nodes.length < 1) return

      // Ignore whitespace before the first argument
      if (node.nodes[0].kind === 'separator' && node.nodes[0].value.trim() === '') {
        node.nodes.shift()
      }

      let pathNode = node.nodes[0]
      if (pathNode.kind !== 'word') return

      let path = pathNode.value

      // For the theme function arguments, we require all separators to contain
      // comma (`,`), spaces alone should be merged into the previous word to
      // avoid splitting in this case:
      //
      // theme(--color-red-500 / 75%) theme(--color-red-500 / 75%, foo, bar)
      //
      // We only need to do this for the first node, as the fallback values are
      // passed through as-is.
      let skipUntilIndex = 1
      for (let i = skipUntilIndex; i < node.nodes.length; i++) {
        if (node.nodes[i].value.includes(',')) {
          break
        }
        path += ValueParser.toCss([node.nodes[i]])
        skipUntilIndex = i + 1
      }

      path = eventuallyUnquote(path)
      let fallbackValues = node.nodes.slice(skipUntilIndex + 1)

      let replacement =
        fallbackValues.length > 0 ? handle(path, ValueParser.toCss(fallbackValues)) : handle(path)
      if (replacement === null) return

      {
        let idx = ctx.index - 1
        while (idx !== -1) {
          let previous = ctx.siblings[idx]
          // Skip the space separator
          if (previous.kind === 'separator' && previous.value.trim() === '') {
            idx -= 1
            continue
          }

          // If the previous node is a word and contains an operator, we need to
          // wrap the replacement in parentheses to make the output less
          // ambiguous.
          //
          // Input:
          // - `calc(100dvh-theme(spacing.2))`
          //
          // Output:
          // - `calc(100dvh-(--spacing(2)))`
          //
          // Not:
          // -`calc(100dvh---spacing(2))`
          //
          if (/^[-+*/]$/.test(previous.value.trim())) {
            replacement = `(${replacement})`
          }

          break
        }
      }

      return WalkAction.Replace(ValueParser.parse(replacement))
    }
  })

  return ValueParser.toCss(ast)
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

// ----

function* walkVariants(variant: Variant) {
  function* inner(
    variant: Variant,
    parent: Extract<Variant, { kind: 'compound' }> | null = null,
  ): Iterable<[Variant, Extract<Variant, { kind: 'compound' }> | null]> {
    yield [variant, parent]

    if (variant.kind === 'compound') {
      yield* inner(variant.variant, variant)
    }
  }

  yield* inner(variant, null)
}

function parseCandidate(designSystem: DesignSystem, input: string) {
  return designSystem.parseCandidate(
    designSystem.theme.prefix && !input.startsWith(`${designSystem.theme.prefix}:`)
      ? `${designSystem.theme.prefix}:${input}`
      : input,
  )
}

function printUnprefixedCandidate(designSystem: DesignSystem, candidate: Candidate) {
  let candidateString = designSystem.printCandidate(candidate)

  return designSystem.theme.prefix && candidateString.startsWith(`${designSystem.theme.prefix}:`)
    ? candidateString.slice(designSystem.theme.prefix.length + 1)
    : candidateString
}

// ----

const SPACING_KEY = Symbol()

// We prefer bare values over arbitrary values such as `left-[6px]` →
// `left-1.5`.
//
// There are situations where this doesn't always make sense. E.g.:
// `left-[99999px]` → `left-24999.75`.
//
// We could try and analyze the incoming value and bail out if we detect certain
// patterns. But a first step would be to limit the bare values for large values
// and keep them low. The largest rem value we have is for the 2xl breakpoint,
// which is 96rem, which is 1536px.
const MAX_BARE_VALUE_IN_PX = 1536
const MAX_BARE_VALUE_IN_REM = MAX_BARE_VALUE_IN_PX / 16

function isReasonableBareValue(value: number, designSystem: DesignSystem, rem: number | null) {
  let spacingMultiplier = designSystem.resolveThemeValue('--spacing')
  if (spacingMultiplier === undefined) return false

  let parsed = dimensions.get(constantFoldDeclaration(spacingMultiplier, rem))
  if (parsed === null) return false

  let [spacingValue, spacingUnit] = parsed
  let bareValueInPixels = value * spacingValue

  if (spacingUnit === 'px') return bareValueInPixels <= MAX_BARE_VALUE_IN_PX
  if (spacingUnit === 'rem') return bareValueInPixels <= MAX_BARE_VALUE_IN_REM
  return false
}

function createSpacingCache(
  designSystem: DesignSystem,
  options?: CanonicalizeOptions,
): DesignSystem['storage'][typeof SPACING_KEY] {
  let spacingMultiplier = designSystem.resolveThemeValue('--spacing')
  if (spacingMultiplier === undefined) return null

  spacingMultiplier = constantFoldDeclaration(spacingMultiplier, options?.rem ?? null)

  let parsed = dimensions.get(spacingMultiplier)
  if (!parsed) return null

  let [value, unit] = parsed

  return new DefaultMap<string, number | null>((input) => {
    // If we already know that the spacing multiplier is 0, all spacing
    // multipliers will also be 0. No need to even try and parse/canonicalize
    // the input value.
    if (value === 0) return null

    let parsed = dimensions.get(constantFoldDeclaration(input, options?.rem ?? null))
    if (!parsed) return null

    let [myValue, myUnit] = parsed
    if (myUnit !== unit) return null

    return myValue / value
  })
}

function arbitraryUtilities(candidate: Candidate, options: InternalCanonicalizeOptions): Candidate {
  // We are only interested in arbitrary properties and arbitrary values
  if (
    // Arbitrary property
    candidate.kind !== 'arbitrary' &&
    // Arbitrary value
    !(candidate.kind === 'functional' && candidate.value?.kind === 'arbitrary')
  ) {
    return candidate
  }

  let designSystem = options.designSystem
  let utilities = designSystem.storage[PRE_COMPUTED_UTILITIES_KEY].get(options.signatureOptions)
  let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options.signatureOptions)
  let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(options.signatureOptions)

  let targetCandidateString = designSystem.printCandidate(candidate)

  // Compute the signature for the target candidate
  let targetSignature = signatures.get(targetCandidateString)
  if (typeof targetSignature !== 'string') return candidate

  // Try a few options to find a suitable replacement utility
  for (let replacementCandidate of tryReplacements(candidate)) {
    if (!hasSameSignature(candidate, replacementCandidate)) {
      continue
    }

    // Ensure that if CSS variables were used, that they are still used
    if (!allVariablesAreUsed(designSystem, candidate, replacementCandidate)) {
      continue
    }

    return replacementCandidate
  }

  return candidate

  function* tryReplacements(
    candidate: Extract<Candidate, { kind: 'functional' | 'arbitrary' }>,
  ): Generator<Candidate> {
    // Find a corresponding utility for the same signature
    let replacements = utilities.get(designSystem.printCandidate(candidate))

    // Multiple utilities can map to the same signature.
    if (replacements.length > 1) {
      // Prefer positive values over negative values
      let maybeReplacement: string | undefined = undefined
      for (let replacement of replacements) {
        if (replacement[0] === '-') continue // Skip negative values

        // If multiple non-negative replacements exists then we are unsure
        // what to do, so let's bail.
        if (maybeReplacement) return

        // Consider this replacement
        maybeReplacement = replacement
      }

      if (maybeReplacement) {
        for (let replacementCandidate of parseCandidate(designSystem, maybeReplacement)) {
          yield replacementCandidate
        }
      }

      return
    }

    // If we didn't find any replacement utilities, let's try to strip the
    // modifier and find a replacement then. If we do, we can try to re-add the
    // modifier later and verify if we have a valid migration.
    //
    // This is necessary because `text-red-500/50` will not be pre-computed,
    // only `text-red-500` will.
    if (replacements.length === 0 && candidate.modifier) {
      let candidateWithoutModifier = { ...candidate, modifier: null }
      let targetSignatureWithoutModifier = signatures.get(
        designSystem.printCandidate(candidateWithoutModifier),
      )
      if (typeof targetSignatureWithoutModifier === 'string') {
        for (let replacementCandidate of tryReplacements(candidateWithoutModifier)) {
          yield Object.assign({}, replacementCandidate, { modifier: candidate.modifier })
        }
      }
    }

    // If only a single utility maps to the signature, we can use that as the
    // replacement.
    if (replacements.length === 1) {
      for (let replacementCandidate of parseCandidate(designSystem, replacements[0])) {
        yield replacementCandidate
      }
    }

    // Find a corresponding functional utility for the same signature
    else if (replacements.length === 0) {
      // An arbitrary property will only set a single property, we can use that
      // to find functional utilities that also set this property.
      let value =
        candidate.kind === 'arbitrary' ? candidate.value : (candidate.value?.value ?? null)
      if (value === null) return

      // Try to canonicalize any incoming arbitrary value. Canonicalization of
      // `rem` and `px` values will be converted to `px`, so we have to
      // canonicalize the spacing multiplier as well.
      if (
        options.signatureOptions.rem !== null &&
        candidate.kind === 'functional' &&
        candidate.value?.kind === 'arbitrary'
      ) {
        let bareValue = designSystem.storage[SPACING_KEY]?.get(value) ?? null
        if (bareValue !== null) {
          if (
            isValidSpacingMultiplier(bareValue) &&
            isReasonableBareValue(bareValue, designSystem, options.signatureOptions.rem)
          ) {
            yield Object.assign({}, candidate, {
              value: { kind: 'named', value: bareValue, fraction: null },
            })
          }
        }
      }

      let spacingMultiplier = designSystem.storage[SPACING_KEY]?.get(value) ?? null
      let onlyNegative = spacingMultiplier !== null && spacingMultiplier < 0
      if (spacingMultiplier !== null) spacingMultiplier = Math.abs(spacingMultiplier)

      let index = designSystem.storage[UTILITY_INDEX_KEY]
      let signatureDeclarations = designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(
        options.signatureOptions,
      )
      let properties = signatureDeclarations.get(designSystem.printCandidate(candidate))?.keys()
      let possibleValues = spacingMultiplier === null ? [value] : [value, `${spacingMultiplier}`]
      for (let root of index.functionalRootsThatCanSet(properties ?? [], possibleValues)) {
        if (onlyNegative && root[0] !== '-') continue

        // Try as bare value
        for (let replacementCandidate of parseCandidate(designSystem, `${root}-${value}`)) {
          yield replacementCandidate
        }

        // Try as bare value with modifier
        if (candidate.modifier) {
          for (let replacementCandidate of parseCandidate(
            designSystem,
            `${root}-${value}${candidate.modifier}`,
          )) {
            yield replacementCandidate
          }
        }

        // Try bare value based on the `--spacing` value. E.g.:
        //
        // - `w-[64rem]` → `w-256`
        if (
          spacingMultiplier !== null &&
          isValidSpacingMultiplier(spacingMultiplier) &&
          isReasonableBareValue(spacingMultiplier, designSystem, options.signatureOptions.rem)
        ) {
          for (let replacementCandidate of parseCandidate(
            designSystem,
            `${root}-${spacingMultiplier}`,
          )) {
            yield replacementCandidate
          }

          // Try bare value based on the `--spacing` value, but with a modifier
          if (candidate.modifier) {
            for (let replacementCandidate of parseCandidate(
              designSystem,
              `${root}-${spacingMultiplier}${printModifier(candidate.modifier)}`,
            )) {
              yield replacementCandidate
            }
          }
        }

        // Try as arbitrary value
        for (let replacementCandidate of parseCandidate(designSystem, `${root}-[${value}]`)) {
          yield replacementCandidate
        }

        // Try as arbitrary value with modifier
        if (candidate.modifier) {
          for (let replacementCandidate of parseCandidate(
            designSystem,
            `${root}-[${value}]${printModifier(candidate.modifier)}`,
          )) {
            yield replacementCandidate
          }
        }
      }
    }
  }
}

// Let's make sure that all variables used in the value are also all used in the
// found replacement. If not, then we are dealing with a different namespace or
// we could lose functionality in case the variable was changed higher up in the
// DOM tree.
function allVariablesAreUsed(
  designSystem: DesignSystem,
  candidate: Candidate,
  replacement: Candidate,
) {
  let value: string | null = null

  // Functional utility with arbitrary value and variables
  if (
    candidate.kind === 'functional' &&
    candidate.value?.kind === 'arbitrary' &&
    candidate.value.value.includes('var(--')
  ) {
    value = candidate.value.value
  }

  // Arbitrary property with variables
  else if (candidate.kind === 'arbitrary' && candidate.value.includes('var(--')) {
    value = candidate.value
  }

  // No variables in the value, so this is a safe migration
  if (value === null) {
    return true
  }

  compileWithoutThemeInline(designSystem, designSystem.printCandidate(replacement))
  let replacementAsCss = designSystem
    .candidatesToCss([designSystem.printCandidate(replacement)])
    .join('\n')

  let isSafeMigration = true
  walk(ValueParser.parse(value), (node) => {
    if (node.kind === 'function' && node.value === 'var') {
      let variable = node.nodes[0].value
      let r = new RegExp(`var\\(${variable}[,)]\\s*`, 'g')
      if (
        // We need to check if the variable is used in the replacement
        !r.test(replacementAsCss) ||
        // The value cannot be set to a different value in the
        // replacement because that would make it an unsafe migration
        replacementAsCss.includes(`${variable}:`)
      ) {
        isSafeMigration = false
        return WalkAction.Stop
      }
    }
  })

  return isSafeMigration
}

// ----

function bareValueUtilities(candidate: Candidate, options: InternalCanonicalizeOptions): Candidate {
  // We are only interested in bare value utilities
  if (candidate.kind !== 'functional' || candidate.value?.kind !== 'named') {
    return candidate
  }

  let designSystem = options.designSystem
  let utilities = designSystem.storage[PRE_COMPUTED_UTILITIES_KEY].get(options.signatureOptions)
  let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options.signatureOptions)
  let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(options.signatureOptions)

  let targetCandidateString = designSystem.printCandidate(candidate)

  // Compute the signature for the target candidate
  let targetSignature = signatures.get(targetCandidateString)
  if (typeof targetSignature !== 'string') return candidate

  // Try a few options to find a suitable replacement utility
  for (let replacementCandidate of tryReplacements(candidate)) {
    if (!hasSameSignature(candidate, replacementCandidate)) {
      continue
    }

    return replacementCandidate
  }

  return candidate

  function* tryReplacements(
    candidate: Extract<Candidate, { kind: 'functional' }>,
  ): Generator<Candidate> {
    // Find a corresponding utility for the same signature
    let replacements = utilities.get(designSystem.printCandidate(candidate))

    // Multiple utilities can map to the same signature.
    if (replacements.length > 1) {
      // Prefer positive values over negative values
      let maybeReplacement: string | undefined = undefined
      for (let replacement of replacements) {
        if (replacement[0] === '-') continue // Skip negative values

        // If multiple non-negative replacements exists then we are unsure
        // what to do, so let's bail.
        if (maybeReplacement) return

        // Consider this replacement
        maybeReplacement = replacement
      }

      if (maybeReplacement) {
        for (let replacementCandidate of parseCandidate(designSystem, maybeReplacement)) {
          yield replacementCandidate
        }
      }

      return
    }

    // If we didn't find any replacement utilities, let's try to strip the
    // modifier and find a replacement then. If we do, we can try to re-add the
    // modifier later and verify if we have a valid migration.
    //
    // This is necessary because `text-red-500/50` will not be pre-computed,
    // only `text-red-500` will.
    if (replacements.length === 0 && candidate.modifier) {
      let candidateWithoutModifier = { ...candidate, modifier: null }
      let targetSignatureWithoutModifier = signatures.get(
        designSystem.printCandidate(candidateWithoutModifier),
      )
      if (typeof targetSignatureWithoutModifier === 'string') {
        for (let replacementCandidate of tryReplacements(candidateWithoutModifier)) {
          yield Object.assign({}, replacementCandidate, { modifier: candidate.modifier })
        }
      }
    }

    // If only a single utility maps to the signature, we can use that as the
    // replacement.
    if (replacements.length === 1) {
      for (let replacementCandidate of parseCandidate(designSystem, replacements[0])) {
        yield replacementCandidate
      }
    }
  }
}

// ----

const DEPRECATION_MAP = new Map([
  ['order-none', 'order-0'],
  ['break-words', 'wrap-break-word'],
  ['overflow-ellipsis', 'text-ellipsis'],
])

const DEPRECATION_TRANSFORMATION_MAP = new Map([
  [/^(-)?start-(.*?)$/, '$1inset-s-$2'],
  [/^(-)?end-(.*?)$/, '$1inset-e-$2'],
])

function* tryDeprecatedUtilities(candidate: string) {
  // Try static replacements
  let replacement = DEPRECATION_MAP.get(candidate)
  if (replacement) yield replacement

  // Try dynamic replacements
  for (let [searchValue, replaceValue] of DEPRECATION_TRANSFORMATION_MAP) {
    let replacement = candidate.replace(searchValue, replaceValue)
    if (replacement === candidate) continue

    yield replacement
  }
}

function deprecatedUtilities(
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
): Candidate {
  let designSystem = options.designSystem
  let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(options.signatureOptions)

  let targetCandidateString = printUnprefixedCandidate(designSystem, candidate)

  for (let replacementString of tryDeprecatedUtilities(targetCandidateString)) {
    if (!hasSameSignature(candidate, replacementString)) {
      continue
    }

    let [replacement] = parseCandidate(designSystem, replacementString)
    return replacement
  }

  return candidate
}

// ----

function arbitraryVariants(
  variant: Variant,
  options: InternalCanonicalizeOptions,
): Variant | Variant[] {
  let designSystem = options.designSystem
  let signatures = designSystem.storage[VARIANT_SIGNATURE_KEY].get(options.signatureOptions.rem)
  let variants = designSystem.storage[PRE_COMPUTED_VARIANTS_KEY].get(options.signatureOptions.rem)

  let iterator = walkVariants(variant)
  for (let [variant, parent] of iterator) {
    if (variant.kind === 'compound') continue

    let targetString = designSystem.printVariant(variant)
    let targetSignature = signatures.get(targetString)
    if (typeof targetSignature !== 'string') continue

    let foundVariants = variants.get(targetSignature)
    if (foundVariants.length === 0) continue

    // The variant is already in a canonical form, e.g.: `min-lg` and `lg`
    // produce the same CSS, but both are valid so we keep them as-is.
    if (foundVariants.includes(targetString)) continue

    let foundVariant = foundVariants[0]
    let parsedVariant = designSystem.parseVariant(foundVariant)
    if (parsedVariant === null) continue
    if (parent && !designSystem.variants.compoundsWith(parent.root, parsedVariant)) continue

    replaceObject(variant, parsedVariant)
  }

  return variant
}

// ----

function dropUnnecessaryDataTypes(
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
): Candidate {
  let designSystem = options.designSystem
  let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options.signatureOptions)

  if (
    candidate.kind === 'functional' &&
    candidate.value?.kind === 'arbitrary' &&
    candidate.value.dataType !== null
  ) {
    let replacement = designSystem.printCandidate({
      ...candidate,
      value: { ...candidate.value, dataType: null },
    })

    if (signatures.get(designSystem.printCandidate(candidate)) === signatures.get(replacement)) {
      candidate.value.dataType = null
    }
  }

  return candidate
}

// ----

function arbitraryValueToBareValueUtility(
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
): Candidate {
  // We are only interested in functional utilities with arbitrary values
  if (candidate.kind !== 'functional' || candidate.value?.kind !== 'arbitrary') {
    return candidate
  }

  let designSystem = options.designSystem
  let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options.signatureOptions)

  let expectedSignature = signatures.get(designSystem.printCandidate(candidate))
  if (expectedSignature === null) return candidate

  for (let value of tryValueReplacements(candidate)) {
    let newSignature = signatures.get(designSystem.printCandidate({ ...candidate, value }))
    if (newSignature === expectedSignature) {
      candidate.value = value
      return candidate
    }
  }

  return candidate
}

function arbitraryValueToBareValueVariant(variant: Variant): Variant | Variant[] {
  let iterator = walkVariants(variant)
  for (let [variant] of iterator) {
    // Convert `data-[selected]` to `data-selected`
    if (
      variant.kind === 'functional' &&
      variant.root === 'data' &&
      variant.value?.kind === 'arbitrary' &&
      !variant.value.value.includes('=')
    ) {
      variant.value = {
        kind: 'named',
        value: variant.value.value,
      }
    }

    // Convert `aria-[selected="true"]` to `aria-selected`
    else if (
      variant.kind === 'functional' &&
      variant.root === 'aria' &&
      variant.value?.kind === 'arbitrary' &&
      (variant.value.value.endsWith('=true') ||
        variant.value.value.endsWith('="true"') ||
        variant.value.value.endsWith("='true'"))
    ) {
      let [key, _value] = segment(variant.value.value, '=')
      if (
        // aria-[foo~="true"]
        key[key.length - 1] === '~' ||
        // aria-[foo|="true"]
        key[key.length - 1] === '|' ||
        // aria-[foo^="true"]
        key[key.length - 1] === '^' ||
        // aria-[foo$="true"]
        key[key.length - 1] === '$' ||
        // aria-[foo*="true"]
        key[key.length - 1] === '*'
      ) {
        continue
      }

      variant.value = {
        kind: 'named',
        value: variant.value.value.slice(0, variant.value.value.indexOf('=')),
      }
    }

    // Convert `supports-[gap]` to `supports-gap`
    else if (
      variant.kind === 'functional' &&
      variant.root === 'supports' &&
      variant.value?.kind === 'arbitrary' &&
      /^[a-z-][a-z0-9-]*$/i.test(variant.value.value)
    ) {
      variant.value = {
        kind: 'named',
        value: variant.value.value,
      }
    }
  }

  return variant
}

// Convert functional utilities with arbitrary values to bare values if we can.
// We know that bare values can only be:
//
// 1. A number (with increments of .25)
// 2. A percentage (with increments of .25 followed by a `%`)
// 3. A ratio with whole numbers
//
// Not a bare value per se, but if we are dealing with a keyword, that could
// potentially also look like a bare value (aka no `[` or `]`). E.g.:
// ```diff
// grid-cols-[subgrid]
// grid-cols-subgrid
// ```
function* tryValueReplacements(
  candidate: Extract<Candidate, { kind: 'functional' }>,
  value: string = candidate.value?.value ?? '',
  seen: Set<string> = new Set(),
): Generator<NamedUtilityValue> {
  if (seen.has(value)) return
  seen.add(value)

  // 0. Just try to drop the square brackets and see if it works
  // 1. A number (with increments of .25)
  yield {
    kind: 'named',
    value,
    fraction: null,
  }

  // 2. A percentage (with increments of .25 followed by a `%`)
  //    Try to drop the `%` and see if it works
  if (value.endsWith('%') && isValidSpacingMultiplier(value.slice(0, -1))) {
    yield {
      kind: 'named',
      value: value.slice(0, -1),
      fraction: null,
    }
  }

  // 3. A ratio with whole numbers
  if (value.includes('/')) {
    let [numerator, denominator] = value.split('/')
    if (isPositiveInteger(numerator) && isPositiveInteger(denominator)) {
      yield {
        kind: 'named',
        value: numerator,
        fraction: `${numerator}/${denominator}`,
      }
    }
  }

  // It could also be that we have `20px`, we can try just `20` and see if it
  // results in the same signature.
  let allNumbersAndFractions = new Set<string>()

  // Figure out all numbers and fractions in the value
  for (let match of value.matchAll(/(\d+\/\d+)|(\d+\.?\d+)/g)) {
    allNumbersAndFractions.add(match[0].trim())
  }

  // Sort the numbers and fractions where the smallest length comes first. This
  // will result in the smallest replacement.
  let options = Array.from(allNumbersAndFractions).sort((a, z) => {
    return a.length - z.length
  })

  // Try all the options
  for (let option of options) {
    yield* tryValueReplacements(candidate, option, seen)
  }
}

// ----

function isSingleSelector(ast: SelectorParser.SelectorAstNode[]): boolean {
  if (ast.length === 1 && ast[0].kind === 'list') return false
  return true
}

function isAttributeSelector(node: SelectorParser.SelectorNode): boolean {
  return node.value[0] === '[' && node.value[node.value.length - 1] === ']'
}

function modernizeArbitraryValuesVariant(
  variant: Variant,
  options: InternalCanonicalizeOptions,
): Variant | Variant[] {
  let result = [variant]
  let designSystem = options.designSystem
  let signatures = designSystem.storage[VARIANT_SIGNATURE_KEY].get(options.signatureOptions.rem)

  let iterator = walkVariants(variant)
  for (let [variant, parent] of iterator) {
    // Forward modifier from the root to the compound variant
    if (
      variant.kind === 'compound' &&
      (variant.root === 'has' || variant.root === 'not' || variant.root === 'in')
    ) {
      if (variant.modifier !== null) {
        if ('modifier' in variant.variant) {
          variant.variant.modifier = variant.modifier
          variant.modifier = null
        }
      }
    }

    // Expecting an arbitrary variant
    if (variant.kind === 'arbitrary') {
      // Expecting a non-relative arbitrary variant
      if (variant.relative) continue

      let ast = SelectorParser.parse(variant.selector)

      // Expecting a single selector node
      if (!isSingleSelector(ast)) continue

      // Keep the existing arbitrary variant modernizations working on a flat
      // selector sequence while the parser exposes complex selectors as a node.
      if (ast.length === 1 && ast[0].kind === 'complex') {
        ast = ast[0].nodes
      }

      // `[&>*]` can be replaced with `*`
      if (
        // Only top-level, so `has-[&>*]` is not supported
        parent === null &&
        // [&_>_*]:flex
        //  ^ ^ ^
        ast.length === 3 &&
        ast[0].kind === 'selector' &&
        ast[0].value === '&' &&
        ast[1].kind === 'combinator' &&
        ast[1].value === '>' &&
        ast[2].kind === 'selector' &&
        ast[2].value === '*'
      ) {
        replaceObject(variant, designSystem.parseVariant('*'))
        continue
      }

      // `[&_*]` can be replaced with `**`
      if (
        // Only top-level, so `has-[&_*]` is not supported
        parent === null &&
        // [&_*]:flex
        //  ^ ^
        ast.length === 3 &&
        ast[0].kind === 'selector' &&
        ast[0].value === '&' &&
        ast[1].kind === 'combinator' &&
        ast[1].value === ' ' &&
        ast[2].kind === 'selector' &&
        ast[2].value === '*'
      ) {
        replaceObject(variant, designSystem.parseVariant('**'))
        continue
      }

      // `[&:has(…)]` can be replaced with `has-[…]`
      if (
        // Only top-level, so `group-[&:has(…)]` is not covered

        parent === null &&
        // [&:has(…)]:flex
        //  ^ ^^^^^^
        ast.length === 1 &&
        ast[0].kind === 'compound' &&
        ast[0].nodes.length === 2 &&
        ast[0].nodes[0].kind === 'selector' &&
        ast[0].nodes[0].value === '&' &&
        ast[0].nodes[1].kind === 'function' &&
        ast[0].nodes[1].value === ':has' &&
        ast[0].nodes[1].nodes.length === 1 &&
        ast[0].nodes[1].nodes[0].kind === 'selector'
      ) {
        replaceObject(
          variant,
          designSystem.parseVariant(`has-[${SelectorParser.toCss(ast[0].nodes[1].nodes, true)}]`),
        )
        continue
      }

      // `in-*` variant. If the selector ends with ` &`, we can convert it to an
      // `in-*` variant.
      //
      // E.g.: `[[data-visible]_&]` => `in-data-visible`
      if (
        // Only top-level, so `in-[&_[data-visible]]` is not supported
        parent === null &&
        // [[data-visible]___&]:flex
        //  ^^^^^^^^^^^^^^ ^ ^
        ast.length === 3 &&
        ast[0].kind === 'selector' &&
        ast[1].kind === 'combinator' &&
        ast[1].value === ' ' &&
        ast[2].kind === 'selector' &&
        ast[2].value === '&'
      ) {
        ast.pop() // Remove the nesting node
        ast.pop() // Remove the combinator

        // When handling a compound like `in-[[data-visible]]`, we will first
        // handle `[[data-visible]]`, then the parent `in-*` part. This means
        // that we can convert `[[data-visible]_&]` to `in-[[data-visible]]`.
        //
        // Later this gets converted to `in-data-visible`.
        replaceObject(variant, designSystem.parseVariant(`in-[${SelectorParser.toCss(ast, true)}]`))
        continue
      }

      // Hoist `not` modifier for `@media` or `@supports` variants
      //
      // E.g.: `[@media_not_(scripting:none)]:` -> `not-[@media_(scripting:none)]:`
      if (
        // Only top-level, so something like `in-[@media(scripting:none)]`
        // (which is not valid anyway) is not supported
        parent === null &&
        // [@media_not(scripting:none)]:flex
        //  ^^^^^^^^^^^^^^^^^^^^^^^^^^^
        ast[0].kind === 'selector' &&
        (ast[0].value === '@media' || ast[0].value === '@supports')
      ) {
        let targetSignature = signatures.get(designSystem.printVariant(variant))

        let parsed = ValueParser.parse(SelectorParser.toCss(ast, true))
        let containsNot = false
        walk(parsed, (node) => {
          if (node.kind === 'word' && node.value === 'not') {
            containsNot = true
            return WalkAction.Replace([])
          }
        })

        // Remove unnecessary whitespace
        parsed = ValueParser.parse(ValueParser.toCss(parsed))
        walk(parsed, (node) => {
          if (node.kind === 'separator' && node.value !== ' ' && node.value.trim() === '') {
            // node.value contains at least 2 spaces. Normalize it to a single
            // space.
            node.value = ' '
          }
        })

        if (containsNot) {
          let hoistedNot = designSystem.parseVariant(`not-[${ValueParser.toCss(parsed)}]`)
          if (hoistedNot === null) continue
          let hoistedNotSignature = signatures.get(designSystem.printVariant(hoistedNot))
          if (targetSignature === hoistedNotSignature) {
            replaceObject(variant, hoistedNot)
            continue
          }
        }
      }

      let prefixedVariant: Variant | null = null

      // Handling a child combinator. E.g.: `[&>[data-visible]]` => `*:data-visible`
      if (
        // Only top-level, so `has-[&>[data-visible]]` is not supported
        parent === null &&
        // [&_>_[data-visible]]:flex
        //  ^ ^ ^^^^^^^^^^^^^^
        ast.length === 3 &&
        ast[0].kind === 'selector' &&
        ast[0].value === '&' &&
        ast[1].kind === 'combinator' &&
        ast[1].value === '>' &&
        ast[2].kind === 'selector' &&
        (ast[2].value[0] === ':' || isAttributeSelector(ast[2]))
      ) {
        ast = [ast[2]]
        prefixedVariant = designSystem.parseVariant('*')
      }

      // Handling a grand child combinator. E.g.: `[&_[data-visible]]` => `**:data-visible`
      if (
        // Only top-level, so `has-[&_[data-visible]]` is not supported
        parent === null &&
        // [&_[data-visible]]:flex
        //  ^ ^^^^^^^^^^^^^^
        ast.length === 3 &&
        ast[0].kind === 'selector' &&
        ast[0].value === '&' &&
        ast[1].kind === 'combinator' &&
        ast[1].value === ' ' &&
        ast[2].kind === 'selector' &&
        (ast[2].value[0] === ':' || isAttributeSelector(ast[2]))
      ) {
        ast = [ast[2]]
        prefixedVariant = designSystem.parseVariant('**')
      }

      let selectorNodes = ast
      walk(selectorNodes, {
        enter(node) {
          // Filter out `&`. E.g.: `&[data-foo]` => `[data-foo]`
          if (node.kind === 'selector' && node.value === '&') {
            return WalkAction.Replace([])
          }

          if (node.kind === 'function') {
            return WalkAction.Skip
          }
        },
        exit(node) {
          if (node.kind === 'compound' && node.nodes.length === 1) {
            return WalkAction.ReplaceSkip(node.nodes)
          }
        },
      })

      // Expecting a single selector (normal selector or attribute selector)
      if (selectorNodes.length !== 1) continue

      let target = selectorNodes[0]
      if (target.kind === 'function' && target.value === ':is') {
        // Expecting a single selector node
        if (
          !isSingleSelector(target.nodes) ||
          // [foo][bar] is considered a single selector but has multiple nodes
          target.nodes.length !== 1
        ) {
          continue
        }

        // Expecting a single attribute selector
        if (target.nodes[0].kind === 'selector' && !isAttributeSelector(target.nodes[0])) continue

        // Unwrap the selector from inside `&:is(…)`
        target = target.nodes[0]
      }

      // Expecting a pseudo selector (or function)
      if (
        (target.kind === 'function' && target.value[0] === ':') ||
        (target.kind === 'selector' && target.value[0] === ':')
      ) {
        let targetNode = target
        let compoundNot = false
        if (targetNode.kind === 'function' && targetNode.value === ':not') {
          compoundNot = true
          if (targetNode.nodes.length !== 1) continue
          if (targetNode.nodes[0].kind !== 'selector' && targetNode.nodes[0].kind !== 'function') {
            continue
          }
          if (targetNode.nodes[0].value[0] !== ':') continue

          targetNode = targetNode.nodes[0]
        }

        let newVariant = ((value) => {
          if (
            value === ':nth-child' &&
            targetNode.kind === 'function' &&
            targetNode.nodes.length === 1 &&
            targetNode.nodes[0].kind === 'value' &&
            targetNode.nodes[0].value === 'odd'
          ) {
            if (compoundNot) {
              compoundNot = false
              return 'even'
            }
            return 'odd'
          }

          if (
            value === ':nth-child' &&
            targetNode.kind === 'function' &&
            targetNode.nodes.length === 1 &&
            targetNode.nodes[0].kind === 'value' &&
            targetNode.nodes[0].value === 'even'
          ) {
            if (compoundNot) {
              compoundNot = false
              return 'odd'
            }
            return 'even'
          }

          for (let [selector, variantName] of [
            [':nth-child', 'nth'],
            [':nth-last-child', 'nth-last'],
            [':nth-of-type', 'nth-of-type'],
            [':nth-last-of-type', 'nth-of-last-type'],
          ]) {
            if (
              value === selector &&
              targetNode.kind === 'function' &&
              targetNode.nodes.length === 1
            ) {
              if (
                targetNode.nodes.length === 1 &&
                targetNode.nodes[0].kind === 'value' &&
                isPositiveInteger(targetNode.nodes[0].value)
              ) {
                return `${variantName}-${targetNode.nodes[0].value}`
              }

              return `${variantName}-[${SelectorParser.toCss(targetNode.nodes, true)}]`
            }
          }

          // Hoist `not` modifier
          if (compoundNot) {
            let targetSignature = signatures.get(designSystem.printVariant(variant))
            let replacementSignature = signatures.get(`not-[${value}]`)
            if (targetSignature === replacementSignature) {
              return `[&${value}]`
            }
          }

          return null
        })(targetNode.value)

        if (newVariant === null) {
          if (prefixedVariant) {
            replaceObject(variant, {
              kind: 'arbitrary',
              // Pseudo-elements can't be used inside `&:is(…)`, so keep the `&`
              selector: SelectorParser.isPseudoElement(target) ? `&${target.value}` : target.value,
              relative: false,
            } satisfies Variant)

            return [prefixedVariant, variant]
          }

          continue
        }

        // Add `not-` prefix
        if (compoundNot) newVariant = `not-${newVariant}`

        let parsed = designSystem.parseVariant(newVariant)
        if (parsed === null) continue

        // Update original variant
        replaceObject(variant, parsed)
      }

      // Expecting an attribute selector
      else if (target.kind === 'selector' && isAttributeSelector(target)) {
        let attributeSelector = AttributeSelectorParser.parse(target.value)
        if (attributeSelector === null) continue // Invalid attribute selector

        // Migrate `data-*`
        if (attributeSelector.attribute.startsWith('data-')) {
          let name = attributeSelector.attribute.slice(5) // Remove `data-`

          replaceObject(variant, {
            kind: 'functional',
            root: 'data',
            modifier: null,
            value:
              attributeSelector.value === null
                ? { kind: 'named', value: name }
                : {
                    kind: 'arbitrary',
                    value: `${name}${attributeSelector.operator}${attributeSelector.quote ?? ''}${attributeSelector.value}${attributeSelector.quote ?? ''}${attributeSelector.sensitivity ? ` ${attributeSelector.sensitivity}` : ''}`,
                  },
          } satisfies Variant)
        }

        // Migrate `aria-*`
        else if (attributeSelector.attribute.startsWith('aria-')) {
          let name = attributeSelector.attribute.slice(5) // Remove `aria-`
          replaceObject(variant, {
            kind: 'functional',
            root: 'aria',
            modifier: null,
            value:
              attributeSelector.value === null
                ? { kind: 'arbitrary', value: name } // aria-[foo]
                : attributeSelector.operator === '=' &&
                    attributeSelector.value === 'true' &&
                    attributeSelector.sensitivity === null
                  ? { kind: 'named', value: name } // aria-[foo="true"] or aria-[foo='true'] or aria-[foo=true]
                  : {
                      kind: 'arbitrary',
                      value: `${attributeSelector.attribute}${attributeSelector.operator}${attributeSelector.quote ?? ''}${attributeSelector.value}${attributeSelector.quote ?? ''}${attributeSelector.sensitivity ? ` ${attributeSelector.sensitivity}` : ''}`,
                    }, // aria-[foo~="true"], aria-[foo|="true"], …
          } satisfies Variant)
        }

        // Arbitrary attributes
        else {
          replaceObject(variant, {
            kind: 'arbitrary',
            selector: target.value,
            relative: false,
          } satisfies Variant)
        }
      }

      if (prefixedVariant) {
        return [prefixedVariant, variant]
      }
    }
  }

  return result
}

// ---

function optimizeArbitraryValueExpressions(
  candidate: Candidate,
  options: InternalCanonicalizeOptions,
): Candidate {
  if (candidate.kind !== 'functional' || candidate.value?.kind !== 'arbitrary') {
    return candidate
  }

  let designSystem = options.designSystem
  let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(options.signatureOptions)

  let valueAst = ValueParser.parse(candidate.value.value)

  // Start by constant folding the value expression, when dealing with `calc(…)`
  if (valueAst.length === 1 && valueAst[0].kind === 'function' && valueAst[0].value === 'calc') {
    let [folded, foldedValueAst] = constantFoldDeclarationAst(valueAst, null, false)
    if (folded) {
      let replacement = cloneCandidate(candidate)
      replacement.value!.value = ValueParser.toCss(foldedValueAst)

      if (hasSameSignature(candidate, replacement)) {
        candidate = replacement
        valueAst = foldedValueAst
      }
    }
  }

  // Move `-` sign into the arbitrary value itself
  if (candidate.root[0] === '-') {
    // We're dealing with a `var(…)`, keep as-is
    if (valueAst.length === 1 && valueAst[0].kind === 'function' && valueAst[0].value === 'var') {
      return candidate
    }

    // Move `* -1` inside, and try to constant fold to see if it's even worth
    // updating the candidate or not.
    let expressionAst = ValueParser.parse(`calc(${candidate.value!.value} * -1)`)
    let [folded, foldedExpressionAst] = constantFoldDeclarationAst(expressionAst, null, false)
    if (folded) {
      let replacement = cloneCandidate(candidate)

      replacement.root = replacement.root.slice(1) // Drop the leading `-`
      replacement.value!.value = ValueParser.toCss(foldedExpressionAst)

      if (hasSameSignature(candidate, replacement)) {
        candidate = replacement
        valueAst = foldedExpressionAst
      }
    }
  }

  // Move `-` sign out of the arbitrary value
  if (valueAst.length === 1 && valueAst[0].kind === 'function' && valueAst[0].value === 'calc') {
    let calcArgs = valueAst[0].nodes

    // `calc(arg * -1)` or `calc(-1  * arg)`
    if (
      calcArgs.length === 5 &&
      calcArgs[1].kind === 'separator' &&
      calcArgs[1].value === ' ' &&
      calcArgs[2].kind === 'word' &&
      calcArgs[2].value === '*' &&
      calcArgs[3].kind === 'separator' &&
      calcArgs[3].value === ' '
    ) {
      let arg =
        calcArgs[4].kind === 'word' && calcArgs[4].value === '-1'
          ? calcArgs[0]
          : calcArgs[0].kind === 'word' && calcArgs[0].value === '-1'
            ? calcArgs[4]
            : null

      if (arg) {
        let replacement = cloneCandidate(candidate)
        replacement.root = `-${candidate.root}`
        replacement.value!.value = ValueParser.toCss([arg])

        if (hasSameSignature(candidate, replacement)) {
          candidate = replacement
        }
      }
    }
  }

  return candidate
}

// ----

// Optimize the modifier
//
// E.g.:
//
// - `/[25%]`   → `/25`
// - `/[100%]`  → `/100`    → <empty>
// - `/100`     → <empty>
//
function optimizeModifier(candidate: Candidate, options: InternalCanonicalizeOptions): Candidate {
  // We are only interested in functional or arbitrary utilities with a modifier
  if (
    (candidate.kind !== 'functional' && candidate.kind !== 'arbitrary') ||
    candidate.modifier === null
  ) {
    return candidate
  }

  let designSystem = options.designSystem
  let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options.signatureOptions)

  let targetSignature = signatures.get(designSystem.printCandidate(candidate))
  let modifier = candidate.modifier

  // 1. Try to drop the modifier entirely
  if (
    targetSignature ===
    signatures.get(designSystem.printCandidate({ ...candidate, modifier: null }))
  ) {
    candidate.modifier = null
    return candidate
  }

  // 2. Try to remove the square brackets and the `%` sign
  {
    let newModifier: NamedUtilityValue = {
      kind: 'named',
      value: modifier.value.endsWith('%')
        ? modifier.value.includes('.')
          ? `${Number(modifier.value.slice(0, -1))}`
          : modifier.value.slice(0, -1)
        : modifier.value,
      fraction: null,
    }

    if (
      targetSignature ===
      signatures.get(designSystem.printCandidate({ ...candidate, modifier: newModifier }))
    ) {
      candidate.modifier = newModifier
      return candidate
    }
  }

  // 3. Try to remove the square brackets, but multiply by 100. E.g.: `[0.16]` -> `16`
  {
    let newModifier: NamedUtilityValue = {
      kind: 'named',
      value: `${parseFloat(modifier.value) * 100}`,
      fraction: null,
    }

    if (
      targetSignature ===
      signatures.get(designSystem.printCandidate({ ...candidate, modifier: newModifier }))
    ) {
      candidate.modifier = newModifier
      return candidate
    }
  }

  return candidate
}

export enum SignatureFeatures {
  None = 0,
  ExpandProperties = 1 << 0,
  LogicalToPhysical = 1 << 1,
}

interface SignatureOptions {
  /**
   * The root font size in pixels. If provided, `rem` values will be normalized
   * to `px` values.
   *
   * E.g.: `mt-[16px]` with `rem: 16` will become `mt-4` (assuming `--spacing: 0.25rem`).
   */
  rem: number | null

  /**
   * Features that influence how signatures are computed.
   */
  features: SignatureFeatures
}

// Given a utility, compute a signature that represents the utility. The
// signature will be a normalised form of the generated CSS for the utility, or
// a unique symbol if the utility is not valid. The class in the selector will
// be replaced with the `.x` selector.
//
// This function should only be passed the base utility so `flex`, `hover:flex`
// and `focus:flex` will all use just `flex`. Variants are handled separately.
//
// E.g.:
//
// | UTILITY          | GENERATED SIGNATURE     |
// | ---------------- | ----------------------- |
// | `[display:flex]` | `.x { display: flex; }` |
// | `flex`           | `.x { display: flex; }` |
//
// These produce the same signature, therefore they represent the same utility.
export const UTILITY_SIGNATURE_KEY = Symbol()
function createUtilitySignatureCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof UTILITY_SIGNATURE_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    let outlines = designSystem.storage[UTILITY_OUTLINE_KEY].get(options)

    return new DefaultMap<string, string | symbol>((utility) => {
      let outline = outlines.get(utility)
      if (outline.kind === 'invalid') return Symbol()
      if (outline.kind === 'exact') return printSignature(outline.declarations)

      try {
        // Compute the final signature, by generating the CSS for the utility
        let signature = toCss(compileUtilitySignatureAst(designSystem, utility, options))
        return signature
      } catch {
        // A unique symbol is returned to ensure that 2 signatures resulting in
        // `null` are not considered equal.
        return Symbol()
      }
    })
  })
}

type SignatureDeclarations = Map<string, Set<string>>

const SIGNATURE_DECLARATIONS_KEY = Symbol()
function createSignatureDeclarationsCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof SIGNATURE_DECLARATIONS_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options)
    let outlines = designSystem.storage[UTILITY_OUTLINE_KEY].get(options)

    return new DefaultMap<string, SignatureDeclarations | null>((utility) => {
      let outline = outlines.get(utility)
      if (outline.kind === 'invalid') return null

      let declarations = new DefaultMap((_property: string) => new Set<string>())
      if (outline.kind === 'exact') {
        for (let [property, value] of outline.declarations) declarations.get(property).add(value)
        return declarations
      }

      try {
        let ast = compileUtilitySignatureAst(designSystem, utility, options)

        // Compiling is slow and we always need the signature as well
        if (!signatures.has(utility)) signatures.set(utility, toCss(ast))

        walk(ast, (node) => {
          if (node.kind === 'declaration') declarations.get(node.property).add(node.value!)
        })
        return declarations
      } catch {
        return null
      }
    })
  })
}

// What we can tell about the signature of a utility without going through
// `@apply` and `canonicalizeAst`, because that is slow.
type UtilityOutline =
  | { kind: 'invalid' }
  | { kind: 'unknown' }
  | { kind: 'exact'; declarations: Map<string, string> }
  | { kind: 'partial'; declarations: Map<string, string>; nestedProperties: Set<string> }

const INVALID: UtilityOutline = { kind: 'invalid' }
const UNKNOWN: UtilityOutline = { kind: 'unknown' }

function isIgnoredInSignature(node: AstNode) {
  if (node.kind === 'comment') return true
  if (node.kind === 'declaration') return node.value === undefined || node.property === '--tw-sort'
  return (
    node.kind === 'at-root' &&
    node.nodes.every((child) => child.kind === 'at-rule' && child.name === '@property')
  )
}

const UTILITY_OUTLINE_KEY = Symbol()
function createUtilityOutlineCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof UTILITY_OUTLINE_KEY] {
  let substitutedValues = new DefaultMap((value: string) => {
    let node = decl('--value', value)
    substituteFunctions([node], designSystem)
    return node.value!
  })

  return new DefaultMap((options: SignatureOptions) => {
    let declarationValues = designSystem.storage[DECLARATION_VALUE_KEY].get(options)

    return new DefaultMap((utility: string, self): UtilityOutline => {
      let isCombination = utility.includes(' ')
      if (isCombination) return mergeOutlines(utility.split(' ').map((part) => self.get(part)))

      let isUtilityForApply = !/^--|\s/.test(utility)
      if (!isUtilityForApply) return UNKNOWN

      let { prefix } = designSystem.theme
      if (prefix && !utility.startsWith(prefix)) utility = `${prefix}:${utility}`

      if (designSystem.invalidCandidates.has(utility)) return INVALID

      try {
        return temporarilyDisableThemeInline(designSystem, () => {
          let candidates = designSystem.parseCandidate(utility)
          if (candidates.some((x) => x.variants.length > 0 || x.important)) return UNKNOWN

          let asts = candidates.flatMap((x) => compileBaseUtility(x, designSystem))
          if (asts.length === 0) return INVALID
          if (asts.length > 1) return UNKNOWN
          return createOutline(asts[0])
        })
      } catch {
        return UNKNOWN
      }
    })

    // This has to match what `canonicalizeAst` does to the declarations
    function createOutline(nodes: AstNode[]): UtilityOutline {
      let siblings: Declaration[] = []
      let nestedRules: AstNode[] = []
      for (let node of nodes) {
        if (isIgnoredInSignature(node)) continue

        if (node.kind === 'declaration') {
          if (node.important) return UNKNOWN
          let value = node.value!
          if (THEME_FUNCTION_INVOCATION.test(value)) value = substitutedValues.get(value)
          siblings.push(decl(node.property, value))
        } else if (node.kind === 'at-root' || node.kind === 'context') {
          // Replaced by their children, which can override other declarations
          return UNKNOWN
        } else {
          nestedRules.push(node)
        }
      }

      let declarations = new Map<string, string>()
      for (let idx = 0; idx < siblings.length; idx++) {
        let node = siblings[idx]

        let shadowed = shadowedProperty(node.property)
        let isRedundant = siblings.some((x) => x.property === shadowed && x.value === node.value)
        if (isRedundant) {
          siblings.splice(idx--, 1)
          continue
        }

        if (options.features & SignatureFeatures.ExpandProperties) {
          let expanded = expandDeclaration(node, options.features)
          if (expanded) {
            siblings.splice(idx--, 1, ...(expanded as Declaration[]))
            continue
          }
        }

        let { value } = declarationValues.get(node.value!)
        declarations.set(node.property, normalizeHexColors(node.property, value))
      }

      if (nestedRules.length === 0) return { kind: 'exact', declarations }

      let nestedProperties = withExpansions(propertiesIn(nestedRules))
      if (nestedProperties === 'unknown') return UNKNOWN
      return { kind: 'partial', declarations, nestedProperties }
    }
  })
}

function mergeOutlines(outlines: UtilityOutline[]): UtilityOutline {
  let merged = new Map<string, string>()
  for (let outline of outlines) {
    if (outline.kind !== 'exact') return UNKNOWN

    for (let [property, value] of outline.declarations) {
      let couldBeOverridden = merged.has(property)
      if (couldBeOverridden) return UNKNOWN
      merged.set(property, value)
    }
  }

  for (let outline of outlines) {
    if (outline.kind !== 'exact') return UNKNOWN

    for (let property of outline.declarations.keys()) {
      let shadowed = shadowedProperty(property)
      if (shadowed === null) continue
      let isShadowedByOtherUtility = merged.has(shadowed) && !outline.declarations.has(shadowed)
      if (isShadowedByOtherUtility) return UNKNOWN
    }
  }

  return { kind: 'exact', declarations: merged }
}

// Prints the same as `toCss` for the AST of `compileUtilitySignatureAst`
function printSignature(declarations: Map<string, string>) {
  let css = '.x {\n'
  for (let [property, value] of Array.from(declarations).sort(([a], [z]) => a.localeCompare(z))) {
    css += `  ${property}: ${value};\n`
  }
  return `${css}}\n`
}

function couldMatch(outline: UtilityOutline, target: SignatureDeclarations) {
  if (outline.kind === 'unknown') return true
  if (outline.kind === 'invalid') return false

  for (let [property, value] of outline.declarations) {
    if (!target.has(property) || !target.get(property)!.has(value)) return false
  }
  for (let property of target.keys()) {
    if (outline.declarations.has(property)) continue
    if (outline.kind === 'partial' && outline.nestedProperties.has(property)) continue
    return false
  }
  return true
}

// Ensure hex colors are always lowercased
function normalizeHexColors(property: string, value: string) {
  // Leave CSS variables alone
  if (property[0] === '-' && property[1] === '-') return value

  HEX_REGEX.lastIndex = 0
  return value.replace(HEX_REGEX, (color) => color.toLowerCase())
}

// For each declaration in the signature of a utility, the theme variables that
// are inlined in its value. Two utilities can have the same signature only
// because their theme variables have the same value by default.
//
// E.g.:
//
// | UTILITY   | GENERATED SIGNATURE         | THEME VARIABLES  |
// | --------- | --------------------------- | ---------------- |
// | `mt-card` | `.x { margin-top: 1rem; }`  | `--spacing-card` |
// | `mt-4`    | `.x { margin-top: 1rem; }`  | `--spacing`      |
//
// The declarations are in the same order as in the signature, so utilities with
// the same signature can be compared declaration by declaration.
const UTILITY_THEME_VARIABLES_KEY = Symbol()
function createUtilityThemeVariablesCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof UTILITY_THEME_VARIABLES_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    return new DefaultMap<string, string[] | null>((utility) => {
      try {
        let themeVariables = new DefaultMap<AstNode, Set<string>>(() => new Set())
        let ast = compileUtilitySignatureAst(designSystem, utility, options, themeVariables)

        let result: string[] = []
        walk(ast, (node) => {
          if (node.kind !== 'declaration') return
          result.push(Array.from(themeVariables.get(node)).sort().join(' '))
        })
        return result
      } catch {
        return null
      }
    })
  })
}

// Signatures are computed without `@theme inline`, but the compiled AST nodes are
// cached. Compile them in the same way everywhere, otherwise the result depends
// on what was compiled first.
function compileWithoutThemeInline(designSystem: DesignSystem, utility: string) {
  temporarilyDisableThemeInline(designSystem, () => {
    for (let candidate of parseCandidate(designSystem, utility)) {
      designSystem.compileAstNodes(candidate, CompileAstFlags.RespectImportant)
    }
  })
}

// Compile a utility via `@apply` and optimize the AST for signature comparison.
function compileUtilitySignatureAst(
  designSystem: DesignSystem,
  utility: string,
  options: SignatureOptions,
  themeVariables?: DefaultMap<AstNode, Set<string>>,
) {
  // Ensure the prefix is added to the utility if it is not already present.
  utility =
    designSystem.theme.prefix && !utility.startsWith(designSystem.theme.prefix)
      ? `${designSystem.theme.prefix}:${utility}`
      : utility

  // Use `@apply` to normalize the selector to `.x`
  let ast: AstNode[] = [styleRule('.x', [atRule('@apply', utility)])]

  temporarilyDisableThemeInline(designSystem, () => {
    // There's separate utility caches for respect important vs not
    // so we want to compile them both with `@theme inline` disabled
    for (let candidate of designSystem.parseCandidate(utility)) {
      designSystem.compileAstNodes(candidate, CompileAstFlags.RespectImportant)
    }

    substituteAtApply(ast, designSystem)
  })

  // Optimize the AST. This is needed such that any internal intermediate
  // nodes are gone. This will also cleanup declaration nodes with undefined
  // values or `--tw-sort` declarations.
  canonicalizeAst(designSystem, ast, options, themeVariables)

  return ast
}

// #RGB
// #RGBA
// #RRGGBB
// #RRGGBBAA
const HEX_REGEX = /#(?:[a-f0-9]{8}|[a-f0-9]{6}|[a-f0-9]{4}|[a-f0-9]{3})/gi

// The `--tw-{name}` variables that core utilities set next to a property with a
// different name. All other `--tw-{name}` variables map to the `{name}`
// property.
//
// `--tw-leading` is not in this list on purpose. `text-*` utilities read it, as
// in `line-height: var(--tw-leading, var(--text-sm--line-height))`, so a
// `leading-*` utility also changes the line-height of a `text-*` utility in a
// variant on the same element, like `md:text-base`. Ignoring it would collapse
// `text-sm leading-7` into `text-sm/7`, which doesn't set `--tw-leading`.
const TW_VARIABLE_PROPERTIES: Record<string, string> = {
  '--tw-duration': 'transition-duration',
  '--tw-ease': 'transition-timing-function',
  '--tw-tracking': 'letter-spacing',
}

function shadowedProperty(property: string) {
  if (!property.startsWith('--tw-')) return null
  return TW_VARIABLE_PROPERTIES[property] ?? property.slice(5)
}

const DECLARATION_VALUE_KEY = Symbol()
function createDeclarationValueCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof DECLARATION_VALUE_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    return new DefaultMap((value: string) => {
      // Resolve theme values to their inlined value.
      let themeVariables = new Set<string>()
      if (value.includes('var(')) {
        value = resolveVariablesInValue(value, designSystem, themeVariables)
      }

      let valueAst = ValueParser.parse(value)

      // Very basic `calc(…)` constant folding to handle the spacing scale
      // multiplier:
      //
      // Input:  `--spacing(4)`
      //       → `calc(var(--spacing, 0.25rem) * 4)`
      //       → `calc(0.25rem * 4)`       ← this is the case we will see
      //                                     after inlining the variable
      //       → `1rem`
      let [folded, foldedValueAst] = constantFoldDeclarationAst(valueAst, options.rem)

      // Normalize `calc(…)` expressions such that arguments that are
      // associatively equivalent are rendered in the same way.
      //
      // `calc(var(--foo) * -1)` === `calc(-1 * var(--foo))`
      let [normalized, canonicalizedValueAst] = canonicalizeCalcExpressionsAst(foldedValueAst)

      if (folded || normalized) {
        value = ValueParser.toCss(canonicalizedValueAst)
      }

      // We will normalize the `value`, this is the same kind of logic we use
      // when printing arbitrary values. It will remove unnecessary whitespace.
      //
      // Essentially normalizing the `value` to a canonical form.
      return { value: printArbitraryValue(value), themeVariables: Array.from(themeVariables) }
    })
  })
}

// Optimize the CSS AST to make it suitable for signature comparison. We want to
// expand declarations, ignore comments, sort declarations etc...
//
// The theme variables that are inlined in each declaration are collected in
// `themeVariables`, if provided.
function canonicalizeAst(
  designSystem: DesignSystem,
  ast: AstNode[],
  options: SignatureOptions,
  themeVariables?: DefaultMap<AstNode, Set<string>>,
) {
  let declarationValues = designSystem.storage[DECLARATION_VALUE_KEY].get(options)

  walk(ast, {
    enter(node, ctx) {
      // Optimize declarations
      if (node.kind === 'declaration') {
        if (node.value === undefined || node.property === '--tw-sort') {
          return WalkAction.Replace([])
        }

        // Ignore `--tw-{property}` if `{property}` exists with the same value
        let property = shadowedProperty(node.property)
        if (property !== null) {
          if (
            ctx.siblings.some(
              (sibling) =>
                sibling.kind === 'declaration' &&
                sibling.property === property &&
                node.value === sibling.value &&
                node.important === sibling.important,
            )
          ) {
            return WalkAction.Replace([])
          }
        }

        if (options.features & SignatureFeatures.ExpandProperties) {
          let replacement = expandDeclaration(node, options.features)
          if (replacement) return WalkAction.Replace(replacement)
        }

        let canonical = declarationValues.get(node.value)
        if (themeVariables && canonical.themeVariables.length > 0) {
          let inlined = themeVariables.get(node)
          for (let variable of canonical.themeVariables) inlined.add(variable)
        }
        node.value = canonical.value
      }

      // Replace special nodes with its children
      else if (node.kind === 'context' || node.kind === 'at-root') {
        return WalkAction.Replace(node.nodes)
      }

      // Remove comments
      else if (node.kind === 'comment') {
        return WalkAction.Replace([])
      }

      // Remove at-rules that are not needed for the signature
      else if (node.kind === 'at-rule' && node.name === '@property') {
        return WalkAction.Replace([])
      }
    },
    exit(node) {
      if (node.kind === 'rule' || node.kind === 'at-rule') {
        // Remove declarations that are re-defined again later.
        //
        // This could maybe result in unwanted behavior (because similar
        // properties typically exist for backwards compatibility), but for
        // signature purposes we can assume that the last declaration wins.
        if (node.nodes.length > 1) {
          let seen = new Set<string>()
          for (let i = node.nodes.length - 1; i >= 0; i--) {
            let child = node.nodes[i]
            if (child.kind !== 'declaration') continue
            if (child.value === undefined) continue

            if (seen.has(child.property)) {
              node.nodes.splice(i, 1)
            }
            seen.add(child.property)
          }
        }

        // Sort declarations alphabetically by property name
        node.nodes.sort((a, b) => {
          if (a.kind !== 'declaration') return 0
          if (b.kind !== 'declaration') return 0
          return a.property.localeCompare(b.property)
        })
      }

      //
      else if (node.kind === 'declaration' && node.value) {
        node.value = normalizeHexColors(node.property, node.value)
      }
    },
  })

  return ast
}

// Variables whose theme value is a CSS-wide keyword (e.g.: `unset`) are never
// inlined. These are typically registered as a placeholder to be re-assigned at
// runtime, so two variables that share such a value are not interchangeable.
//
// E.g.:
//
// ```css
// @theme {
//   --foreground: unset;
//   --background: unset;
// }
// ```
//
// Inlining would make `text-(--foreground)` and `text-(--background)` produce
// the same signature `color: unset`, even though they are different at runtime.
//
// https://developer.mozilla.org/en-US/docs/Web/CSS/Reference/Values/Data_types#css-wide_keywords
const CSS_WIDE_KEYWORDS = ['initial', 'inherit', 'revert', 'revert-layer', 'revert-rule', 'unset']

// Resolve theme values to their inlined value.
//
// E.g.:
//
// `[color:var(--color-red-500)]` → `[color:oklch(63.7%_0.237_25.331)]`
// `[color:oklch(63.7%_0.237_25.331)]` → `[color:oklch(63.7%_0.237_25.331)]`
//
// Due to the `@apply` from above, this will become:
//
// ```css
// .example {
//   color: oklch(63.7% 0.237 25.331);
// }
// ```
//
// Which conveniently will be equivalent to: `text-red-500` when we inline the
// value.
//
// Without inlining:
// ```css
// .example {
//   color: var(--color-red-500, oklch(63.7% 0.237 25.331));
// }
// ```
//
// Inlined:
// ```css
// .example {
//   color: oklch(63.7% 0.237 25.331);
// }
// ```
//
// Recently we made sure that utilities like `text-red-500` also generate the
// fallback value for usage in `@reference` mode.
//
// The second assumption is that if you use `var(--key, fallback)` that happens
// to match a known variable _and_ its inlined value. Then we can replace it
// with the inlined variable. This allows us to handle custom `@theme` and
// `@theme inline` definitions.
//
// The inlined variables are added to `inlined`, if provided.
function resolveVariablesInValue(
  value: string,
  designSystem: DesignSystem,
  inlined?: Set<string>,
): string {
  let changed = false
  let valueAst = ValueParser.parse(value)

  let seen = new Set<string>()
  walk(valueAst, (valueNode) => {
    if (valueNode.kind !== 'function') return
    if (valueNode.value !== 'var') return

    // Resolve the underlying value of the variable
    if (valueNode.nodes.length !== 1 && valueNode.nodes.length < 3) {
      return
    }

    let variable = valueNode.nodes[0].value

    // Drop the prefix from the variable name if it is present. The
    // internal variable doesn't have the prefix.
    if (designSystem.theme.prefix && variable.startsWith(`--${designSystem.theme.prefix}-`)) {
      variable = variable.slice(`--${designSystem.theme.prefix}-`.length)
    }
    let variableValue = designSystem.resolveThemeValue(variable)
    // Prevent infinite recursion when the variable value contains the
    // variable itself.
    if (seen.has(variable)) return
    seen.add(variable)
    if (variableValue === undefined) return // Couldn't resolve the variable

    // CSS-wide keywords are never inlined
    if (CSS_WIDE_KEYWORDS.includes(variableValue.toLowerCase())) return

    // Inject variable fallbacks when no fallback is present yet.
    //
    // A fallback could consist of multiple values.
    //
    // E.g.:
    //
    // ```
    // var(--font-sans, ui-sans-serif, system-ui, sans-serif, …)
    // ```
    {
      // More than 1 argument means that a fallback is already present
      if (valueNode.nodes.length === 1) {
        // Inject the fallback value into the variable lookup
        changed = true
        valueNode.nodes.push(...ValueParser.parse(`,${variableValue}`))
      }
    }

    // Replace known variable + inlined fallback value with the value
    // itself again
    {
      // We need at least 3 arguments. The variable, the separator and a fallback value.
      if (valueNode.nodes.length >= 3) {
        let nodeAsString = ValueParser.toCss(valueNode.nodes) // This could include more than just the variable
        let constructedValue = `${valueNode.nodes[0].value},${variableValue}`
        if (nodeAsString === constructedValue) {
          changed = true
          inlined?.add(variable)
          return WalkAction.Replace(ValueParser.parse(variableValue))
        }
      }
    }
  })

  // Replace the value with the new value
  if (changed) return ValueParser.toCss(valueAst)
  return value
}

interface PossibleReplacement {
  // Utilities in the class list can be looked up by their signature instead
  utility: string | null
  properties: Set<string>
}

interface ClassListEntries {
  byDeclaration: Map<string, string[]>
  withoutKnownDeclaration: string[]
  propertySets: Set<Set<string>>
}

function isSubset<T>(a: Set<T>, b: Set<T>) {
  if (a.size > b.size) return false
  for (let item of a) {
    if (!b.has(item)) return false
  }
  return true
}

function suffixAfterRoot(designSystem: DesignSystem, utility: string) {
  for (let candidate of parseCandidate(designSystem, utility)) {
    if (candidate.kind !== 'functional' || candidate.value === null) continue
    return printUnprefixedCandidate(designSystem, candidate).slice(candidate.root.length)
  }
  return null
}

// E.g.: `-mt-0` does the same as `mt-0`
function isRedundantNegative(name: string, signatures: DefaultMap<string, string | symbol>) {
  return (
    name[0] === '-' && name.endsWith('-0') && signatures.get(name) === signatures.get(name.slice(1))
  )
}

const UTILITY_INDEX_KEY = Symbol()

const CLASS_LIST_ENTRIES_KEY = Symbol()
function createClassListEntriesCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof CLASS_LIST_ENTRIES_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    let signatureDeclarations = designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(options)
    let outlines = designSystem.storage[UTILITY_OUTLINE_KEY].get(options)

    let propertySetByKey = new DefaultMap((key: string) => new Set(key.split('\0')))

    return new DefaultMap((group: UtilityGroup): ClassListEntries => {
      let byDeclaration = new DefaultMap((_declaration: string) => [] as string[])
      let withoutKnownDeclaration: string[] = []
      let propertySets = new Set<Set<string>>()

      for (let utility of group.utilitiesInClassList()) {
        let outline = outlines.get(utility)
        if (outline.kind === 'invalid') continue

        let [firstDeclaration] = outline.kind === 'unknown' ? [] : outline.declarations
        if (firstDeclaration) byDeclaration.get(firstDeclaration.join(':')).push(utility)
        else withoutKnownDeclaration.push(utility)

        let declarations =
          outline.kind === 'exact' ? outline.declarations : signatureDeclarations.get(utility)
        if (declarations === null || declarations.size === 0) continue
        propertySets.add(propertySetByKey.get(Array.from(declarations.keys()).join('\0')))
      }

      return { byDeclaration, withoutKnownDeclaration, propertySets }
    })
  })
}

// Computing the signature of the whole class list is slow, so this only looks at
// the utilities that can set the same properties.
const PRE_COMPUTED_UTILITIES_KEY = Symbol()
function createPreComputedUtilitiesCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof PRE_COMPUTED_UTILITIES_KEY] {
  return new DefaultMap((options: SignatureOptions) => {
    let index = designSystem.storage[UTILITY_INDEX_KEY]
    let signatures = designSystem.storage[UTILITY_SIGNATURE_KEY].get(options)
    let signatureDeclarations = designSystem.storage[SIGNATURE_DECLARATIONS_KEY].get(options)
    let hasSameSignature = designSystem.storage[COMPARE_CANDIDATES_KEY].get(options)
    let entries = designSystem.storage[CLASS_LIST_ENTRIES_KEY].get(options)

    return new DefaultMap((target: string) => {
      let declarations = signatureDeclarations.get(target)
      if (declarations === null) return []

      let result = new Set<string>()
      for (let group of index.groupsThatCanSet(declarations.keys())) {
        let { byDeclaration, withoutKnownDeclaration } = entries.get(group)

        let utilities = withoutKnownDeclaration.slice()
        for (let [property, values] of declarations) {
          for (let value of values) {
            let declaration = `${property}:${value}`
            if (byDeclaration.has(declaration)) utilities.push(...byDeclaration.get(declaration)!)
          }
        }

        for (let utility of utilities) {
          if (!hasSameSignature(target, utility)) continue
          if (isRedundantNegative(utility, signatures)) continue
          result.add(utility)
        }
      }
      return Array.from(result)
    })
  })
}

// Given a variant, compute a signature that represents the variant. The
// signature will be a normalised form of the generated CSS for the variant, or
// a unique symbol if the variant is not valid. The class in the selector will
// be replaced with `.x`.
//
// E.g.:
//
// | VARIANT          | GENERATED SIGNATURE           |
// | ---------------- | ----------------------------- |
// | `[&:focus]:flex` | `.x:focus { display: flex; }` |
// | `focus:flex`     | `.x:focus { display: flex; }` |
//
// These produce the same signature, therefore they represent the same variant.
export const VARIANT_SIGNATURE_KEY = Symbol()
function createVariantSignatureCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof VARIANT_SIGNATURE_KEY] {
  return new DefaultMap((rem: number | null) => {
    return new DefaultMap<string, string | symbol>((variant) => {
      try {
        // Ensure the prefix is added to the utility if it is not already present.
        variant =
          designSystem.theme.prefix && !variant.startsWith(designSystem.theme.prefix)
            ? `${designSystem.theme.prefix}:${variant}`
            : variant

        // Use `@apply` to normalize the selector to `.x`
        let ast: AstNode[] = [styleRule('.x', [atRule('@apply', `${variant}:flex`)])]
        substituteAtApply(ast, designSystem)

        // Canonicalize selectors to their minimal form
        walk(ast, (node) => {
          // Variants that generate `@scope` rules wrap them in `context` nodes,
          // which `toCss` doesn't print. Unwrap them so the signature includes
          // the `@scope` rule.
          if (node.kind === 'context') {
            return WalkAction.Replace(node.nodes)
          }

          // At-rules
          else if (node.kind === 'at-rule') {
            // Normalize dimensions such that equivalent values in different
            // units are considered the same. E.g.: with a root font size of
            // `16px`, `@media (width >= 64rem)` and `@media (width >= 1024px)`
            // are equivalent.
            node.params = constantFoldDeclaration(node.params, rem)

            if (node.params.includes(' ')) {
              node.params = normalizeAtRuleParamsWhitespace(
                node.params,
                node.name !== '@media' && node.name !== '@container',
              )
            }
          }

          // Style rules
          else if (node.kind === 'rule') {
            let selectorAst = SelectorParser.parse(node.selector)
            let changed = false
            walk(selectorAst, (node) => {
              // Assumption: when we have a list of selectors: `.foo, .bar` we
              // want to mark this as changed because this will be re-printed as
              // `.foo,.bar`.
              //
              // Similarly, when we receive a combinator like `.foo + .bar`, this
              // will be printed as `.foo+.bar`.
              //
              // It could be that this was already optimal, but then this would be
              // a no-op situation.
              if (node.kind === 'list' || node.kind === 'combinator') {
                changed = true
              }

              // Remove unnecessary `:is(…)` selectors
              else if (node.kind === 'function' && node.value === ':is') {
                // A single selector inside of `:is(…)` can be replaced with the
                // selector itself.
                //
                // E.g.: `:is(.foo)` → `.foo`
                //
                // But not a selector list: `&:is(.foo,.bar)` → `&.foo,.bar`
                // would mean `&.foo, & .bar` in nesting.
                if (node.nodes.length === 1 && node.nodes[0].kind !== 'list') {
                  changed = true
                  return WalkAction.Replace(node.nodes)
                }

                // A selector with the universal selector `*` followed by a pseudo
                // class, can be replaced with the pseudo class itself.
                else if (
                  node.nodes.length === 2 &&
                  node.nodes[0].kind === 'selector' &&
                  node.nodes[0].value === '*' &&
                  node.nodes[1].kind === 'selector' &&
                  node.nodes[1].value[0] === ':'
                ) {
                  changed = true
                  return WalkAction.Replace(node.nodes[1])
                }
              }

              // Ensure `*` exists before pseudo selectors inside of `:not(…)`,
              // `:where(…)`, …
              //
              // E.g.:
              //
              // `:not(:first-child)` → `:not(*:first-child)`
              //
              else if (
                node.kind === 'function' &&
                node.value[0] === ':' &&
                node.nodes[0]?.kind === 'selector' &&
                node.nodes[0]?.value[0] === ':'
              ) {
                changed = true
                node.nodes.unshift({ kind: 'selector', value: '*' })
              }
            })

            if (changed) {
              node.selector = SelectorParser.toCss(selectorAst, true)
            }
          }
        })

        // Compute the final signature, by generating the CSS for the variant
        let signature = toCss(ast)
        return signature
      } catch {
        // A unique symbol is returned to ensure that 2 signatures resulting in
        // `null` are not considered equal.
        return Symbol()
      }
    })
  })
}

// Remove whitespace in at-rule params that doesn't change their meaning, in a
// single pass. E.g.: `(width >= 64rem)` → `(width>=64rem)`.
//
// Whitespace between other characters is collapsed to a single space, because
// it can be a descendant combinator. E.g.: `@scope (.foo .bar)` and
// `@scope (.foo.bar)` match different elements. The same goes for whitespace
// before a `:` (`.foo :hover`), unless whitespace follows the `:` as well
// (`(pointer : fine)`), or the params can't contain selectors (`@media` and
// `@container`). Strings and escaped characters are kept as-is.
function normalizeAtRuleParamsWhitespace(params: string, canContainSelectors: boolean) {
  let result = ''
  let pendingSpace = false
  let quote = 0

  // Whether the last character in `result` is escaped. E.g.: the `+` in
  // `.foo\+ .bar` is part of the class name, not a delimiter.
  let escaped = false

  // Whether `result` ends with a hex escape that has no whitespace after it
  // yet. E.g.: `\2b` in `.foo\2b .bar`.
  let openHexEscape = false

  for (let i = 0; i < params.length; i++) {
    let char = params.charCodeAt(i)

    // Copy strings verbatim, including escapes
    if (quote !== 0) {
      result += params[i]
      escaped = false
      if (char === BACKSLASH && i + 1 < params.length) {
        result += params[++i]
      } else if (char === quote) {
        quote = 0
      }
      continue
    }

    if (isWhitespace(char)) {
      // Leading whitespace is dropped
      pendingSpace = result.length > 0
      continue
    }

    // Only keep whitespace between two characters that need it. Trailing
    // whitespace is dropped, because no character follows it.
    let space =
      pendingSpace &&
      (escaped || !dropsWhitespaceAfter(result.charCodeAt(result.length - 1))) &&
      !dropsWhitespaceBefore(char) &&
      !(char === COLON && (!canContainSelectors || isWhitespace(params.charCodeAt(i + 1))))
    pendingSpace = false

    // A hex escape needs whitespace to end it when a hex digit or another
    // space follows. E.g.: `.foo\2b  .bar` is `.foo\+ .bar`, but `.foo\2b>.bar`
    // and `.foo\2b >.bar` are the same.
    if (openHexEscape && (space || isHexDigit(char))) result += ' '
    if (space) result += ' '

    result += params[i]
    escaped = false
    openHexEscape = false

    if (char === BACKSLASH && i + 1 < params.length) {
      if (isHexDigit(params.charCodeAt(i + 1))) {
        // A hex escape has up to 6 hex digits, and consumes one whitespace
        // character after it. E.g.: `.foo\2b .bar` is `.foo\+.bar`, so only
        // a second space would be a descendant combinator.
        let end = i + 1
        while (end < i + 7 && end < params.length && isHexDigit(params.charCodeAt(end))) end++
        result += params.slice(i + 1, end)
        i = end - 1
        if (isWhitespace(params.charCodeAt(i + 1))) {
          i++

          // CSS treats CRLF as one newline
          if (params.charCodeAt(i) === 0x0d && params.charCodeAt(i + 1) === 0x0a) i++
        }
        openHexEscape = true
      } else {
        result += params[++i]
      }
      escaped = true
    } else if (char === SINGLE_QUOTE || char === DOUBLE_QUOTE) {
      quote = char
    }
  }

  return result
}

// `(`, `,`, `:`, `<`, `>`, `=`, `+`, `~` and `/`
function dropsWhitespaceAfter(char: number) {
  return (
    char === OPEN_PAREN ||
    char === 0x2c ||
    char === COLON ||
    char === 0x3c ||
    char === GREATER_THAN ||
    char === 0x3d ||
    char === 0x2b ||
    char === 0x7e ||
    char === 0x2f
  )
}

// `(`, `)`, `,`, `<`, `>`, `=`, `+`, `~` and `/`
function dropsWhitespaceBefore(char: number) {
  return (
    char === OPEN_PAREN ||
    char === CLOSE_PAREN ||
    char === 0x2c ||
    char === 0x3c ||
    char === GREATER_THAN ||
    char === 0x3d ||
    char === 0x2b ||
    char === 0x7e ||
    char === 0x2f
  )
}

export const PRE_COMPUTED_VARIANTS_KEY = Symbol()
function createPreComputedVariantsCache(
  designSystem: DesignSystem,
): DesignSystem['storage'][typeof PRE_COMPUTED_VARIANTS_KEY] {
  return new DefaultMap((rem: number | null) => {
    let signatures = designSystem.storage[VARIANT_SIGNATURE_KEY].get(rem)
    let lookup = new DefaultMap<string, string[]>(() => [])

    for (let [root, variant] of designSystem.variants.entries()) {
      // Actual static variants
      if (variant.kind === 'static') {
        let signature = signatures.get(root)
        if (typeof signature !== 'string') continue
        lookup.get(signature).push(root)
      }

      // Functional variants with known values, e.g.: `max-lg`, `@min-md`, …
      else if (variant.kind === 'functional') {
        for (let value of designSystem.variants.getCompletions(root)) {
          let name = root === '@' ? `@${value}` : `${root}-${value}`
          let signature = signatures.get(name)
          if (typeof signature !== 'string') continue
          lookup.get(signature).push(name)
        }
      }
    }

    return lookup
  })
}

const designSystemsWithoutThemeInline = new WeakSet<DesignSystem>()
function temporarilyDisableThemeInline<T>(designSystem: DesignSystem, cb: () => T): T {
  let isAlreadyDisabled = designSystemsWithoutThemeInline.has(designSystem)
  if (isAlreadyDisabled) return cb()

  // Turn off `@theme inline` feature such that `@theme` and `@theme inline` are
  // considered the same. The biggest motivation for this is referencing
  // variables in another namespace that happen to contain the same value as the
  // utility's own namespaces it is reading from.
  //
  // E.g.:
  //
  // The `max-w-*` utility doesn't read from the `--breakpoint-*` namespace.
  // But it does read from the `--container-*` namespace. It also happens to
  // be the case that `--breakpoint-md` and `--container-3xl` are the exact
  // same value.
  //
  // If you then use the `max-w-(--breakpoint-md)` utility, inlining the
  // variable would mean:
  //  - `max-w-(--breakpoint-md)` → `max-width: 48rem;` → `max-w-3xl`
  //  - `max-w-(--contianer-3xl)` → `max-width: 48rem;` → `max-w-3xl`
  //
  // Not inlining the variable would mean:
  // - `max-w-(--breakpoint-md)` → `max-width: var(--breakpoint-md);` → `max-w-(--breakpoint-md)`
  // - `max-w-(--container-3xl)` → `max-width: var(--container-3xl);` → `max-w-3xl`

  // @ts-expect-error We are monkey-patching a method that's considered private
  // in TypeScript
  let originalGet = designSystem.theme.values.get

  // Track all values with the inline option set, so we can restore them later.
  let restorableInlineOptions = new Set<{ options: ThemeOptions }>()

  // @ts-expect-error We are monkey-patching a method that's considered private
  // in TypeScript
  designSystem.theme.values.get = (key: string) => {
    // @ts-expect-error We are monkey-patching a method that's considered private
    // in TypeScript
    let value = originalGet.call(designSystem.theme.values, key)
    if (value === undefined) return value

    // Remove `inline` if it was set
    if (value.options & ThemeOptions.INLINE) {
      restorableInlineOptions.add(value)
      value.options &= ~ThemeOptions.INLINE
    }

    return value
  }

  designSystemsWithoutThemeInline.add(designSystem)
  try {
    // Run the callback with the `@theme inline` feature disabled
    return cb()
  } finally {
    designSystemsWithoutThemeInline.delete(designSystem)

    // Restore the `@theme inline` to the original value
    // @ts-expect-error We are monkey-patching a method that's private
    designSystem.theme.values.get = originalGet

    // Re-add the `inline` option, in case future lookups are done
    for (let value of restorableInlineOptions) {
      value.options |= ThemeOptions.INLINE
    }
  }
}

// Generator that generates all combinations of the given set. Using a generator
// so we can stop early when we found a suitable combination.
//
// NOTE:
//
// 1. Yield biggest combinations first
// 2. Sets of size 1 and 0 are not yielded
function* combinations<T>(arr: T[]): Generator<T[]> {
  let n = arr.length
  let limit = 1n << BigInt(n)

  for (let k = n; k >= 2; k--) {
    let mask = (1n << BigInt(k)) - 1n

    while (mask < limit) {
      let out = []
      for (let i = 0; i < n; i++) {
        if ((mask >> BigInt(i)) & 1n) {
          out.push(arr[i])
        }
      }
      yield out

      // Gosper's hack:
      // - https://programmingforinsomniacs.blogspot.com/2018/03/gospers-hack-explained.html
      // - https://rosettacode.org/wiki/Gosper%27s_hack
      //
      // We need to generate the next mask in lexicographical order.
      let carry = mask & -mask
      let ripple = mask + carry
      mask = (((ripple ^ mask) >> 2n) / carry) | ripple
    }
  }
}

export function intersection<T>(a: Set<T>, b: Set<T>): Set<T> {
  // @ts-expect-error Set.prototype.intersection is only available in Node.js v22+
  if (typeof a.intersection === 'function') return a.intersection(b)

  // Polyfill for environments that do not support Set.prototype.intersection yet
  if (a.size === 0 || b.size === 0) return new Set<T>()

  let result = new Set<T>()
  for (let item of a) {
    if (b.has(item)) {
      result.add(item)
    }
  }

  return result
}
