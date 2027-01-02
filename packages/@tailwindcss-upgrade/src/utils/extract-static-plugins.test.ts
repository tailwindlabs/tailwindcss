import dedent from 'dedent'
import { describe, expect, test } from 'vitest'
import { extractStaticImportMap, findStaticPlugins } from './extract-static-plugins'

const js = dedent

describe('findStaticPlugins', () => {
  test('parses all export styles', () => {
    expect(
      findStaticPlugins(js`
        import plugin1 from './plugin1'

        export default {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        }
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])

    expect(
      findStaticPlugins(js`
        import plugin1 from './plugin1'

        export default {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        } as any
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])

    expect(
      findStaticPlugins(js`
        import plugin1 from './plugin1'

        export default {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        } satisfies any
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])

    expect(
      findStaticPlugins(js`
        const plugin1 = require('./plugin1')

        module.exports =  {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        } as any
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])

    expect(
      findStaticPlugins(js`
        const plugin1 = require('./plugin1')

        module.exports =  {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        } satisfies any
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])

    expect(
      findStaticPlugins(js`
        const plugin1 = require('./plugin1')

        module.exports =  {
          plugins: [plugin1, 'plugin2', require('./plugin3')]
        }
    `),
    ).toEqual([
      ['./plugin1', null],
      ['plugin2', null],
      ['./plugin3', null],
    ])
  })

  test('can extract plugin options', () => {
    expect(
      findStaticPlugins(js`
        import plugin1 from './plugin1'
        import plugin2 from './plugin2'

        export default {
          plugins: [
            plugin1({
              foo: 'bar',
            }),
            plugin2(),
            require('./plugin3')({
              foo: 'bar',
            }),
          ]
        }
    `),
    ).toEqual([
      ['./plugin1', { foo: 'bar' }],
      ['./plugin2', null],
      ['./plugin3', { foo: 'bar' }],
    ])
  })

  test('can extract all supported data types', () => {
    expect(
      findStaticPlugins(js`
        import plugin from 'plugin'

        export default {
          plugins: [
            plugin({
              'is-arr-mixed': [null, true, false, 1234567, 1.35, 'foo', 'bar', 'true'],
              'is-arr': ['foo', 'bar'],
              'is-null': null,
              'is-true': true,
              'is-false': false,
              'is-int': 1234567,
              'is-float': 1.35,
              'is-sci': 1.35e-5,
              'is-str-null': 'null',
              'is-str-true': 'true',
              'is-str-false': 'false',
              'is-str-int': '1234567',
              'is-str-float': '1.35',
              'is-str-sci': '1.35e-5',
            }),
          ]
        }
    `),
    ).toEqual([
      [
        'plugin',
        {
          'is-arr-mixed': [null, true, false, 1234567, 1.35, 'foo', 'bar', 'true'],
          'is-arr': ['foo', 'bar'],
          'is-null': null,
          'is-true': true,
          'is-false': false,
          'is-int': 1234567,
          'is-float': 1.35,
          'is-sci': 1.35e-5,
          'is-str-null': 'null',
          'is-str-true': 'true',
          'is-str-false': 'false',
          'is-str-int': '1234567',
          'is-str-float': '1.35',
          'is-str-sci': '1.35e-5',
        },
      ],
    ])
  })

  test('bails out on import * as import', () => {
    expect(
      findStaticPlugins(js`
        import * as plugin from './plugin'

        export default {
          plugins: [plugin]
        }
      `),
    ).toEqual(null)
  })

  test('bails out on inline plugins', () => {
    expect(
      findStaticPlugins(js`
        import plugin1 from './plugin1'

        export default {
          plugins: [plugin1, () => {} ]
        }
      `),
    ).toEqual(null)

    expect(
      findStaticPlugins(js`
        let plugin1 = () => {}

        export default {
          plugins: [plugin1]
        }
      `),
    ).toEqual(null)
  })

  test('bails out on non `require` calls', () => {
    expect(
      findStaticPlugins(js`
        export default {
          plugins: [load('./plugin1')]
        }
      `),
    ).toEqual(null)
  })

  test('bails out on named imports for plugins', () => {
    expect(
      findStaticPlugins(js`
        import {plugin1} from './plugin1'

        export default {
          plugins: [plugin1]
        }
      `),
    ).toEqual(null)
  })

  test('bails on invalid plugin options', () => {
    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin({ foo }),
          ]
        }
    `),
    ).toEqual(null)

    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin({ foo: { bar: 2 } }),
          ]
        }
    `),
    ).toEqual(null)

    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin({ foo: ${'`bar${""}`'} }),
          ]
        }
    `),
    ).toEqual(null)

    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        const OPTIONS = { foo: 1 }

        export default {
          plugins: [
            plugin(OPTIONS),
          ]
        }
      `),
    ).toEqual(null)

    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        let something = 1

        export default {
          plugins: [
            plugin({ foo: something }),
          ]
        }
    `),
    ).toEqual(null)
  })

  test.each([
    ['an object', `{ bar: 2 }`],
    ['a variable', `something`],
    ['a negative number', `-1`],
    ['a hexadecimal number', `0xff`],
    ['a number with separators', `1_000`],
    ['an empty string', `''`],
    ['an escaped string', `'it\\'s'`],
    ['an empty array', `[]`],
    ['an array with an object', `['a', { b: 1 }]`],
    ['an array with a variable', `['a', something]`],
    ['an array with an interpolated string', '[`a${something}`]'],
  ])('bails when only some plugin options can be migrated: %s', (_, value) => {
    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin({ foo: 'bar', baz: ${value} }),
          ]
        }
      `),
    ).toEqual(null)
  })

  test.each([
    ['a shorthand property', `{ foo: 'bar', baz }`],
    ['a spread', `{ foo: 'bar', ...options }`],
    ['a method', `{ foo: 'bar', baz() {} }`],
    ['a computed key', `{ foo: 'bar', [baz]: 1 }`],
    ['a second argument', `{ foo: 'bar' }, { baz: 1 }`],
  ])('bails when only some plugin options can be migrated: %s', (_, args) => {
    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin(${args}),
          ]
        }
      `),
    ).toEqual(null)
  })

  test.each([
    ['an object', `{ baz: { qux: 1 } }`],
    ['an empty array', `{ baz: [] }`],
    ['a string', `'foo'`],
  ])('bails when the options of a required plugin can not be migrated: %s', (_, args) => {
    expect(
      findStaticPlugins(js`
        export default {
          plugins: [
            require('./plugin')(${args}),
          ]
        }
      `),
    ).toEqual(null)
  })

  test('can extract plugin options next to comments', () => {
    expect(
      findStaticPlugins(js`
        import plugin from './plugin'

        export default {
          plugins: [
            plugin({
              // A comment
              foo: 'bar',
              baz: ['a', /* another comment */ 'b'],
            }),
          ]
        }
      `),
    ).toEqual([['./plugin', { foo: 'bar', baz: ['a', 'b'] }]])
  })

  test('returns no plugins if none are exported', () => {
    expect(
      findStaticPlugins(js`
        export default {
          plugins: []
        }
      `),
    ).toEqual([])

    expect(
      findStaticPlugins(js`
        export default {}
      `),
    ).toEqual([])
  })
})

describe('extractStaticImportMap', () => {
  test('extracts different kind of imports from an ESM file', () => {
    let extracted = extractStaticImportMap(js`
      import plugin1 from './plugin1'
      import * as plugin2 from './plugin2'
      import plugin6, { plugin3, plugin4, default as plugin5 } from './plugin3'
      import plugin8, * as plugin7 from './plugin7'
    `)

    expect(extracted).toEqual({
      plugin1: { module: './plugin1', export: null },
      plugin2: { module: './plugin2', export: '*' },
      plugin3: { module: './plugin3', export: 'plugin3' },
      plugin4: { module: './plugin3', export: 'plugin4' },
      plugin5: { module: './plugin3', export: 'default' },
      plugin6: { module: './plugin3', export: null },
      plugin7: { module: './plugin7', export: '*' },
      plugin8: { module: './plugin7', export: null },
    })
  })

  test('extracts different kind of imports from an CJS file', () => {
    let extracted = extractStaticImportMap(js`
      const plugin1 = require('./plugin1')
      let plugin2 = require('./plugin2')
      var plugin3 = require('./plugin3')

      const {plugin4, foo: plugin5, ...plugin6} = require('./plugin4')
      let {plugin7, foo: plugin8, ...plugin9} = require('./plugin5')
      var {plugin10, foo: plugin11, ...plugin12} = require('./plugin6')
    `)

    expect(extracted).toEqual({
      plugin1: { module: './plugin1', export: null },
      plugin2: { module: './plugin2', export: null },
      plugin3: { module: './plugin3', export: null },
      plugin4: { module: './plugin4', export: 'plugin4' },
      plugin5: { module: './plugin4', export: 'foo' },
      plugin6: { module: './plugin4', export: '*' },
      plugin7: { module: './plugin5', export: 'plugin7' },
      plugin8: { module: './plugin5', export: 'foo' },
      plugin9: { module: './plugin5', export: '*' },
      plugin10: { module: './plugin6', export: 'plugin10' },
      plugin11: { module: './plugin6', export: 'foo' },
      plugin12: { module: './plugin6', export: '*' },
    })
  })
})
