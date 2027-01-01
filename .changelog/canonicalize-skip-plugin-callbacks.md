### Fixed

- Canonicalization: avoid calling plugin `matchUtilities` and `matchComponents` callbacks with unrelated arbitrary values (e.g. `rounded-[10px]` or `[writing-mode:vertical-rl]`) ([#20841](https://github.com/tailwindlabs/tailwindcss/issues/20841))
