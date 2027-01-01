import dedent from 'dedent'
import postcss from 'postcss'
import { expect, it } from 'vitest'
import { formatNodes } from './format-nodes'
import { migrateVariantsDirective } from './migrate-variants-directive'
import { sortBuckets } from './sort-buckets'

const css = dedent

function migrate(input: string) {
  return postcss()
    .use(migrateVariantsDirective())
    .use(sortBuckets())
    .use(formatNodes())
    .process(input, { from: expect.getState().testPath })
    .then((result) => result.css)
}

it('should replace `@variants` with `@layer utilities`', async () => {
  expect(
    await migrate(css`
      @variants hover, focus {
        .foo {
          color: red;
        }
      }
    `),
  ).toMatchInlineSnapshot(`
    "@layer utilities {
      .foo {
        color: red;
      }
    }"
  `)
})

it('should unwrap `@variants` that is already inside an `@layer`', async () => {
  expect(
    await migrate(css`
      @layer utilities {
        @variants hover, focus {
          .foo {
            color: red;
          }
        }

        @media print {
          @variants hover {
            .bar {
              color: blue;
            }
          }
        }
      }
    `),
  ).toMatchInlineSnapshot(`
    "@layer utilities {
        .foo {
          color: red;
        }

      @media print {
          .bar {
            color: blue;
          }
      }
    }"
  `)
})
