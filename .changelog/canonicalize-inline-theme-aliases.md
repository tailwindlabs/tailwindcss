### Fixed

- Canonicalization: recognize inline theme aliases (e.g. `text-(--text-primary)` → `text-text-primary` when `--color-text-primary` is an inline alias for `--text-primary`) and preserve the referenced variable in the generated CSS
