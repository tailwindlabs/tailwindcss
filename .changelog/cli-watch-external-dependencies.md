### Fixed

- Ensure `@tailwindcss/cli` in `--watch` mode rebuilds when an imported CSS file, JS config, or plugin outside of the current directory changes
- Ensure `@tailwindcss/cli` in `--watch=always` mode doesn't hang on a full rebuild when the input comes from stdin
