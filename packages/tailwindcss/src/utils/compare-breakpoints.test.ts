import { expect, it } from 'vitest'
import { compareBreakpoints } from './compare-breakpoints'

it.each([
  ['asc', ['10px', '-10px', '5px'], ['-10px', '5px', '10px']],
  ['desc', ['-10px', '10px', '5px'], ['10px', '5px', '-10px']],
  ['asc', ['+10px', '5px'], ['5px', '+10px']],
] as const)(
  'should sort signed values with the same unit together (%s)',
  (direction, input, expected) => {
    expect([...input].sort((a, z) => compareBreakpoints(a, z, direction))).toEqual(expected)
  },
)
