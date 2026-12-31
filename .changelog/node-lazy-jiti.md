### Fixed

- Improve startup time of `@tailwindcss/node` and the packages that use it (e.g. `@tailwindcss/cli`, `@tailwindcss/postcss` and `@tailwindcss/vite`) by only loading `jiti` when a `@config` or `@plugin` file needs it
