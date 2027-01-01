### Fixed

- Return every item of a two-item array from a JS config in `theme(…)` (e.g. `theme(fontFamily.sans)` with `['Inter', 'sans-serif']` returned `Inter`)
- Resolve numbers from a JS config in `theme(…)` (e.g. `theme(zIndex.modal)` with `1000`) instead of throwing an error or using the fallback
