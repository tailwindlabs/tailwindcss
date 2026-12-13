### Fixed

- Emit the variables of a `@theme` that comes after a `@reference` (e.g. `@reference "tailwindcss/theme"; @theme { --color-brand: … }`), instead of leaving them undefined
