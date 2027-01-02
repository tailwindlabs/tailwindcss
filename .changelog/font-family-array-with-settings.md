### Fixed

- Don't crash or drop the `font-*` utility when a `fontFamily` value in a JS config combines an array of font families with `fontFeatureSettings` or `fontVariationSettings`, also when migrating it with `@tailwindcss/upgrade` (e.g. `sans: [['Inter', 'sans-serif'], { fontFeatureSettings: '"cv11"' }]`)
