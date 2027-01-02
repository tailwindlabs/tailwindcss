### Fixed

- Rebase every image of an `image-set(…)` without a space after its commas in imported stylesheets (e.g. `image-set("a.png" 1x,"b.png" 2x)` no longer becomes `image-set(url("./a.png") 1x, url(./2x))`)
