import { expect, test } from 'vitest'
import { optimize } from './optimize'

const css = String.raw

test('vendor prefixes are only added once', () => {
  let input = css`
    .foo {
      mask-image: var(--mask);
      mask-composite: intersect;
      text-decoration: inherit;
      backdrop-filter: var(--filter);
      user-select: none;
    }
  `

  expect(optimize(input).code).toMatchInlineSnapshot(`
    ".foo {
      -webkit-mask-image: var(--mask);
      mask-image: var(--mask);
      -webkit-text-decoration: inherit;
      text-decoration: inherit;
      -webkit-backdrop-filter: var(--filter);
      backdrop-filter: var(--filter);
      -webkit-user-select: none;
      user-select: none;
      -webkit-mask-composite: source-in;
      mask-composite: intersect;
    }
    "
  `)
  expect(optimize(input, { minify: true }).code).toMatchInlineSnapshot(
    `".foo{-webkit-mask-image:var(--mask);mask-image:var(--mask);-webkit-text-decoration:inherit;text-decoration:inherit;-webkit-backdrop-filter:var(--filter);backdrop-filter:var(--filter);-webkit-user-select:none;user-select:none;-webkit-mask-composite:source-in;mask-composite:intersect}"`,
  )
})

test('vendor prefixes are added to nested rules', () => {
  let input = css`
    .foo {
      color: red;
      @media print {
        text-decoration-color: var(--color);
      }
    }
    @media print {
      .bar {
        color: blue;
      }
    }
  `

  expect(optimize(input).code).toMatchInlineSnapshot(`
    ".foo {
      color: red;
    }

    @media print {
      .foo {
        -webkit-text-decoration-color: var(--color);
        text-decoration-color: var(--color);
      }

      .bar {
        color: #00f;
      }
    }
    "
  `)
})
