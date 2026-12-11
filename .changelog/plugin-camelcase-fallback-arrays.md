### Fixed

- Convert camelCase property names with an array of fallback values in plugins to kebab-case (e.g. `backgroundImage: ['…', '…']` in `addUtilities`), instead of emitting the camelCase name
