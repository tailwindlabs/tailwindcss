### Fixed

- Canonicalization: constant fold `calc(…)` in arbitrary properties (e.g. `[flex-grow:calc(1*2)]` → `grow-2` instead of `grow-[calc(1*2)]`)
