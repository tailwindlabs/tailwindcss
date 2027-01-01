### Fixed

- Canonicalization: keep the whitespace around `+` and `-` in math expressions when removing it results in invalid CSS (e.g. `bg-[oklch(from_red_calc(l_-_var(--x))_c_h)]` no longer becomes `bg-[oklch(from_red_calc(l-var(--x))_c_h)]`)
