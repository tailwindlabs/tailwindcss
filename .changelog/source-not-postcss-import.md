### Fixed

- Resolve `@source not "…"` relative to its own file in `@tailwindcss/postcss` when `postcss-import` already inlined that file (e.g. in Vite)
