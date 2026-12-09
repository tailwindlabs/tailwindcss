### Fixed

- Ignore arbitrary properties that start with a `-` not followed by a letter or another `-` (e.g. `[-:T]` from `new RegExp('[-:T]')` no longer generates `-: T;`) ([#20654](https://github.com/tailwindlabs/tailwindcss/issues/20654))
