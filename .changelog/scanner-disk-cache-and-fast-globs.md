### Fixed

- Improve `@tailwindcss/vite` startup and rebuild performance by caching scanned candidates per file inside Vite's `cacheDir` so unchanged files are not re-read on restart
