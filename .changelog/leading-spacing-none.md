### Fixed

- Don't let a custom `--spacing-*` value shadow the `leading-none` static value (e.g. `--spacing-none: 0` no longer makes `leading-none` output `line-height: 0`) ([#19722](https://github.com/tailwindlabs/tailwindcss/issues/19722))
