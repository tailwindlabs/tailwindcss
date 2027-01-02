### Fixed

- Canonicalization: keep the unit when folding a multiplication by `0` (e.g. `delay-[calc(0*100ms)]` → `delay-[0ms]` instead of `delay-[0]`, and `w-[calc(100%-(0*1px))]` → `w-[calc(100%-0px)]` instead of `w-[calc(100%-0)]`)
