### Fixed

- Keep a parent selector that starts with `*` when flattening nested rules (e.g. `*[aria-invalid] { @apply focus:text-red-500; }` no longer becomes `:focus { … }`)
