### Fixed

- Improve style invalidation performance of `*:` and `**:` variants by emitting `& > *` and `& *` directly instead of wrapping them in `:is(…)` ([#20908](https://github.com/tailwindlabs/tailwindcss/issues/20908))
