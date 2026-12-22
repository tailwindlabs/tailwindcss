import type { AstNode } from './ast'
import { compileBaseUtility } from './compile'
import type { DesignSystem } from './design-system'
import { possibleExpansions } from './expand-declaration'
import { propertiesIn } from './utilities'
import { compare } from './utils/compare'
import { DefaultMap } from './utils/default-map'
import { isValidSpacingMultiplier } from './utils/infer-data-type'

export interface UtilityGroup {
  kind: 'static' | 'functional'
  root: string
  possibleProperties: Set<string> | 'unknown'
  utilitiesInClassList: () => Iterable<string>
}

// Compiling every utility for every value that we want to canonicalize is slow.
// This index finds the few utilities that can set the same properties instead.
//
// E.g.: only `tracking-*` can have the same signature as `[letter-spacing:3px]`
export class UtilityIndex {
  private functionalRoots: Set<string>
  private groups: UtilityGroup[] = []

  private rootsBySuffix = new DefaultMap((_suffix: string) => [] as string[])

  constructor(private designSystem: DesignSystem) {
    let { utilities } = designSystem

    // Sort negative roots after positive roots so that we can try `mt-*` before
    // `-mt-*`. This is especially useful in situations where `-mt-[0px]` can be
    // translated to `mt-[0px]`.
    this.functionalRoots = new Set(
      utilities.keys('functional').sort((a, z) => Number(a[0] === '-') - Number(z[0] === '-')),
    )

    let propertiesByRoot = new DefaultMap((root: string) => this.functionalProperties(root))
    for (let root of this.functionalRoots) {
      this.groups.push({
        kind: 'functional',
        root,
        possibleProperties: union(
          this.rootsThatCanParse(root).map((root) => propertiesByRoot.get(root)),
        ),
        utilitiesInClassList: () => this.functionalUtilitiesInClassList.get(root),
      })
    }

    let staticNames = utilities.keys('static')
    for (let name of staticNames) {
      let isInClassList = utilities.getCompletions(name).length > 0
      if (!isInClassList) continue

      this.groups.push({
        kind: 'static',
        root: name,
        possibleProperties: this.staticProperties(name),
        utilitiesInClassList: () => [name],
      })
    }

    for (let name of [...staticNames, ...this.functionalRoots]) {
      for (let root of this.rootsThatCanParse(name)) {
        if (root !== name) this.rootsBySuffix.get(name.slice(root.length + 1)).push(root)
      }
    }
  }

  groupsThatCanSet(properties: Iterable<string>): UtilityGroup[] {
    return this.groupsByProperties.get(toKey(properties))
  }

  groupsThatCanReplaceMultiple(candidateProperties: Set<string>[]): UtilityGroup[] {
    return this.groupsByMultipleProperties.get(candidateProperties.map(toKey).sort().join('\n'))
  }

  functionalRootsThatCanSet(properties: Iterable<string>, values: string[]): string[] {
    let roots = Array.from(this.functionalRoots)

    let couldChangeHowRootIsParsed = values.some((value) => /[:!]|-[[(]/.test(value))
    if (couldChangeHowRootIsParsed) return roots

    let matches = new Set(values.flatMap((value) => this.rootsOfLongerNames(value)))
    for (let group of this.groupsThatCanSet(properties)) {
      if (group.kind === 'functional') matches.add(group.root)
    }
    return roots.filter((root) => matches.has(root))
  }

  // The roots for which `{root}-{value}` belongs to a utility with a longer name.
  // E.g.: `linear-45` → [`bg`], because `bg-linear-45` belongs to `bg-linear`
  rootsOfLongerNames(value: string): string[] {
    return dashPrefixes(value).flatMap((suffix) =>
      this.rootsBySuffix.has(suffix) ? this.rootsBySuffix.get(suffix) : [],
    )
  }

  firstInClassList(utilities: string[], prefix: string): string | undefined {
    let withoutPrefix = (utility: string) => utility.slice(prefix.length)

    let listed = utilities.filter((utility) => this.isInClassList(withoutPrefix(utility)))
    if (listed.length <= 1) return listed[0] ?? utilities[0]

    // Creating the class list is slow, and only necessary for fractions. All the
    // other utilities are sorted by name.
    if (listed.every((utility) => !utility.includes('/'))) {
      return listed.sort((a, z) => compare(withoutPrefix(a), withoutPrefix(z)))[0]
    }

    this.classListOrder ??= new Map(
      this.designSystem.getClassList().map(([name], idx) => [name, idx]),
    )
    let order = this.classListOrder
    let orderOf = (utility: string) => {
      let name = withoutPrefix(utility)
      let nameWithoutModifier = name.replace(/\/.*$/, '')
      return order.get(name) ?? order.get(nameWithoutModifier) ?? Infinity
    }
    return listed.sort((a, z) => orderOf(a) - orderOf(z))[0]
  }

  private classListOrder: Map<string, number> | null = null

  private groupsByProperties = new DefaultMap((key: string) => {
    let properties = fromKey(key)
    return this.groups.filter(({ possibleProperties }) => {
      if (possibleProperties === 'unknown') return true
      return properties.every((property) => possibleProperties.has(property))
    })
  })

  private groupsByMultipleProperties = new DefaultMap((keys: string) => {
    let seen = new Set<UtilityGroup>()
    let seenMultipleTimes = new Set<UtilityGroup>()
    for (let key of keys.split('\n')) {
      for (let group of this.groupsByProperties.get(key)) {
        if (seen.has(group)) seenMultipleTimes.add(group)
        seen.add(group)
      }
    }
    return Array.from(seenMultipleTimes)
  })

  private functionalUtilitiesInClassList = new DefaultMap((root: string) => {
    let names = new Set<string>()
    for (let completedRoot of this.rootsThatCanParse(root)) {
      for (let name of this.completedNames(completedRoot)) {
        if (completedRoot === root || name.startsWith(`${root}-`)) names.add(name)
      }
    }
    return names
  })

  private *completedNames(root: string) {
    let { utilities } = this.designSystem

    let completions = utilities.getCompletions(root)
    if (root[0] === '-') {
      let positiveCompletions = utilities.getCompletions(root.slice(1))
      completions = completions.concat(positiveCompletions.filter((x) => x.supportsNegative))
    }

    for (let { values, modifiers } of completions) {
      // Modifiers representing numbers can be computed and don't need to be
      // pre-computed. Doing the math and at the time of writing this, this
      // would save you 250k additionally pre-computed utilities...
      let namedModifiers = modifiers.filter((modifier) => !isValidSpacingMultiplier(modifier))

      for (let value of values) {
        let name = value === null ? root : `${root}-${value}`
        yield name
        for (let modifier of namedModifiers) yield `${name}/${modifier}`
      }
    }
  }

  private isInClassList(utility: string) {
    if (this.designSystem.utilities.has(utility, 'static')) return true

    let [root] = this.rootsThatCanParse(utility)
    return root !== undefined && this.functionalUtilitiesInClassList.get(root).has(utility)
  }

  private rootsThatCanParse(utility: string) {
    return dashPrefixes(utility).filter((root) => this.functionalRoots.has(root))
  }

  private functionalProperties(root: string) {
    return union(
      this.designSystem.utilities
        .get(root)
        .filter((utility) => utility.kind === 'functional')
        .map((utility) => withExpansions(utility.possibleProperties?.() ?? 'unknown')),
    )
  }

  private staticProperties(name: string) {
    let { prefix } = this.designSystem.theme
    let nodes: AstNode[] = []
    try {
      for (let candidate of this.designSystem.parseCandidate(prefix ? `${prefix}:${name}` : name)) {
        nodes.push(...compileBaseUtility(candidate, this.designSystem).flat())
      }
    } catch {
      return 'unknown'
    }
    return withExpansions(propertiesIn(nodes))
  }
}

export function withExpansions(properties: Set<string> | 'unknown'): Set<string> | 'unknown' {
  if (properties === 'unknown') return 'unknown'
  return new Set(
    Array.from(properties).flatMap((property) => [property, ...possibleExpansions(property)]),
  )
}

function union(sets: (Set<string> | 'unknown')[]): Set<string> | 'unknown' {
  let result = new Set<string>()
  for (let set of sets) {
    if (set === 'unknown') return 'unknown'
    for (let item of set) result.add(item)
  }
  return result
}

function dashPrefixes(name: string) {
  let prefixes = [name]
  let idx = name.lastIndexOf('-')
  while (idx > 0) {
    prefixes.push(name.slice(0, idx))
    idx = name.lastIndexOf('-', idx - 1)
  }
  return prefixes
}

function toKey(properties: Iterable<string>) {
  return Array.from(properties).sort().join('\0')
}

function fromKey(key: string) {
  return key === '' ? [] : key.split('\0')
}
