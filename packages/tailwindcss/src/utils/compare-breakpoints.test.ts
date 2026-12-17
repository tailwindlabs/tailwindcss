import { describe, expect, test } from 'vitest'
import { compareBreakpoints } from './compare-breakpoints'

describe('compareBreakpoints', () => {
  test('sorts uppercase and mixed-case units in the same bucket as lowercase units', () => {
    expect(['1024PX', '640px', '768Px'].sort((a, z) => compareBreakpoints(a, z, 'asc'))).toEqual([
      '640px',
      '768Px',
      '1024PX',
    ])

    expect(['64REM', '40rem', '48Rem'].sort((a, z) => compareBreakpoints(a, z, 'desc'))).toEqual([
      '64REM',
      '48Rem',
      '40rem',
    ])
  })

  test('handles leading + and - signs when bucketing and comparing values', () => {
    expect(
      ['+1024px', '640px', '-100px', '+480PX'].sort((a, z) => compareBreakpoints(a, z, 'asc')),
    ).toEqual(['-100px', '+480PX', '640px', '+1024px'])

    expect(['+1024px', '640px', '-100px'].sort((a, z) => compareBreakpoints(a, z, 'desc'))).toEqual(
      ['+1024px', '640px', '-100px'],
    )
  })

  test('handles scientific notation and CSS functions consistently', () => {
    expect(['1e3px', '640px', '2e3PX'].sort((a, z) => compareBreakpoints(a, z, 'asc'))).toEqual([
      '640px',
      '1e3px',
      '2e3PX',
    ])

    expect(
      ['calc(100%-2rem)', 'calc(100%-1rem)', '640px'].sort((a, z) =>
        compareBreakpoints(a, z, 'asc'),
      ),
    ).toEqual(['calc(100%-1rem)', 'calc(100%-2rem)', '640px'])
  })
})
