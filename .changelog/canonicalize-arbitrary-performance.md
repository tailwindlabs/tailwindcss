### Fixed

- Canonicalization: improve performance by only trying utilities that can set the same properties (e.g. `[letter-spacing:1px]` → `tracking-[1px]`)
