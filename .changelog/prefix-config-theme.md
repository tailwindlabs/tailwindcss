### Fixed

- Ensure a JS config overrides the default theme when using a prefix (e.g. with `screens: { md: '900px' }`, `tw:md:flex` still used `48rem` while `tw:max-md:flex` used `900px`)
