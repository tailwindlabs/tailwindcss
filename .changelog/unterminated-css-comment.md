### Fixed

- Throw an error for an unterminated comment in CSS instead of parsing the commented out CSS as regular CSS (e.g. `/* .foo { color: red }` at the end of a file no longer generates `* .foo { color: red; }`)
