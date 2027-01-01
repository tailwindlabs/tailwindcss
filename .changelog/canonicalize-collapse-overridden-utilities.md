### Fixed

- Canonicalization: don't drop a utility that sets back a value another utility overrides when collapsing (e.g. `p-4 py-2 pt-4` no longer becomes `p-4 py-2`)
