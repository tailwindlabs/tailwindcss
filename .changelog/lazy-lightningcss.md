### Fixed

- Load `lightningcss` lazily, only when optimizing CSS, so builds with `optimize: false` work on platforms without a `lightningcss` binding ([#20628](https://github.com/tailwindlabs/tailwindcss/issues/20628))
