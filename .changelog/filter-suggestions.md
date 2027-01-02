### Fixed

- Fix missing `filter-none` and `backdrop-filter-none` suggestions in IntelliSense
- Ensure `-hue-rotate-*` and `-backdrop-hue-rotate-*` utilities are suggested in IntelliSense
- Canonicalization: use the negative `hue-rotate` and `backdrop-hue-rotate` utilities for negative arbitrary values (e.g. `hue-rotate-[-15deg]` → `-hue-rotate-15`)
