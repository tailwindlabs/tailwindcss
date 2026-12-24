import { __unstable__loadDesignSystem } from '@tailwindcss/node'
import { expect, test, vi } from 'vitest'
import * as versions from '../../utils/version'
import { migrateCandidate } from './migrate'
vi.spyOn(versions, 'isMajor').mockImplementation((version) => version === 3)

const css = String.raw

// Shared by all tests, because migrating a candidate is slow the first time
let designSystem = await __unstable__loadDesignSystem(
  css`
    @import 'tailwindcss';
    @theme {
      --background-image-gradient-radial: radial-gradient(var(--tw-gradient-stops));
      --background-image-gradient-conic: conic-gradient(
        from 180deg at 50% 50%,
        var(--tw-gradient-stops)
      );
      --background-image-gradient-spot: radial-gradient(circle at top, var(--tw-gradient-stops));
      --background-image-photo: url('/photo.png');
      --background-image-layers:
        url('/photo.png'), radial-gradient(circle, var(--tw-gradient-stops));
    }
  `,
  { base: __dirname },
)

test.each([
  // Named values from the `backgroundImage` theme
  ['bg-gradient-radial', 'bg-radial'],
  ['bg-gradient-conic', 'bg-conic-[from_180deg_at_50%_50%]'],
  ['bg-gradientSpot', 'bg-radial-[circle_at_top]'],
  ['dark:hover:bg-gradient-radial!', 'dark:hover:bg-radial!'],

  // Arbitrary values
  ['bg-[radial-gradient(var(--tw-gradient-stops))]', 'bg-radial'],
  ['bg-[conic-gradient(var(--tw-gradient-stops))]', 'bg-conic'],
  ['bg-[linear-gradient(var(--tw-gradient-stops))]', 'bg-linear-to-b'],
  ['bg-[radial-gradient(ellipse_at_top,var(--tw-gradient-stops))]', 'bg-radial-[ellipse_at_top]'],
  [
    'bg-[image:radial-gradient(ellipse_at_top,_var(--tw-gradient-stops))]',
    'bg-radial-[ellipse_at_top]',
  ],
  [
    'bg-[radial-gradient(circle_at_var(--x)_calc(50%-1px),var(--tw-gradient-stops))]',
    'bg-radial-[circle_at_var(--x)_calc(50%-1px)]',
  ],

  // Extra color stops before the stops of the utilities
  ['bg-[radial-gradient(circle,red,var(--tw-gradient-stops))]', 'bg-radial-[circle,red]'],

  // Gradients that the built-in utilities can't express
  ...[
    'bg-photo',
    'bg-layers',
    'bg-[radial-gradient(circle,red,blue)]',
    'bg-[radial-gradient(var(--tw-gradient-stops),red)]',
    'bg-[repeating-radial-gradient(circle,var(--tw-gradient-stops))]',
    'bg-[linear-gradient(red,blue),radial-gradient(circle,var(--tw-gradient-stops))]',
  ].map((candidate) => [candidate, candidate]),
])('%s => %s', async (candidate, result) => {
  expect(await migrateCandidate(designSystem, {}, candidate)).toEqual(result)
})
