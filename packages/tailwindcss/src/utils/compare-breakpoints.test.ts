import { expect, it } from 'vitest'
import { compareBreakpoints } from './compare-breakpoints'

it('should group signed dimensions in the same unit bucket', () => {
  expect(compareBreakpoints('-10px', '10px', 'asc')).toBeLessThan(0)
  expect(compareBreakpoints('-10px', '10px', 'desc')).toBeGreaterThan(0)
  expect(compareBreakpoints('+10px', '20px', 'asc')).toBeLessThan(0)
  expect(compareBreakpoints('+10px', '20px', 'desc')).toBeGreaterThan(0)
  expect(compareBreakpoints('-20px', '-10px', 'asc')).toBeLessThan(0)
  expect(compareBreakpoints('-20px', '-10px', 'desc')).toBeGreaterThan(0)
})

it('should sort signed and unsigned breakpoints with the same unit correctly', () => {
  expect(
    ['10px', '-10px', '0px', '20px', '-20px'].sort((a, z) => compareBreakpoints(a, z, 'asc')),
  ).toEqual(['-20px', '-10px', '0px', '10px', '20px'])

  expect(
    ['10px', '-10px', '0px', '20px', '-20px'].sort((a, z) => compareBreakpoints(a, z, 'desc')),
  ).toEqual(['20px', '10px', '0px', '-10px', '-20px'])
})
