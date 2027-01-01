### Fixed

- Upgrade: don't silently remove plugins when migrating a JS config file that exports a variable (e.g. `const config = { … }; export default config`)
