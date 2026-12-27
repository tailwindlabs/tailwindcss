### Fixed

- Ensure `@tailwindcss/vite` drops cached compiler state on failed builds so subsequent requests keep reporting the error instead of returning stale CSS
