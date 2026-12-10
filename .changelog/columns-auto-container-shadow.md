### Fixed

- Don't let a custom `--container-auto` value shadow the `columns-auto` static value: values in a fallback theme namespace are now only consulted after the static values ([#19722](https://github.com/tailwindlabs/tailwindcss/issues/19722))
