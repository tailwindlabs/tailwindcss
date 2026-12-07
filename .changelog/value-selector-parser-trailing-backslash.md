### Fixed

- Discard arbitrary values, properties, modifiers and variants that end with a `\` (e.g. `bg-[url(a.png)\]`), instead of generating CSS with `undefined` in it or a `\;` that hides the next declaration
