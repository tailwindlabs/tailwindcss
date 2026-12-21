### Fixed

- Speed up `@tailwindcss/oxide` and `@tailwindcss/vite` startup and glob resolution by persisting a per-file candidate cache in Vite's `cacheDir`, walking files in parallel on the initial scan, and resolving watch globs without re-walking the filesystem
