### Fixed

- Ignore arbitrary properties with an invalid name that starts with a `-` (e.g. `[-:T]` from `new RegExp('[-:T]')` no longer generates `-: T;`) ([#20654](https://github.com/tailwindlabs/tailwindcss/issues/20654))
