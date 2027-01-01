### Fixed

- Upgrade: keep classes that can't be an `@utility` (e.g. `.ProseMirror`) in their `@layer` instead of crashing, and don't drop the other selectors of a list (e.g. `h1` in `.foo, h1`)
