### Fixed

- Allow compound variants like `group-*` and `peer-*` with custom variants that only reuse other variants through `@variant` (e.g. `group-hocus:flex` with `@custom-variant hocus { @variant hover { @slot; } @variant focus { @slot; } }`)
