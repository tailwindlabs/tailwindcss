# Tailwind CSS

A utility-first CSS framework for building custom user interfaces.

Tailwind CSS lets you style interfaces with utility classes in your markup. It scans your source files for class candidates and generates the corresponding CSS.

## Quick start

For an existing Vite project, install Tailwind CSS and its Vite plugin:

```sh
npm install tailwindcss
npm install @tailwindcss/vite
```

Add the plugin to your Vite configuration:

```ts
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [tailwindcss()],
})
```

Import Tailwind in your CSS file:

```css
@import 'tailwindcss';
```

With that CSS loaded by your page, use utility classes in your markup:

```html
<div class="underline m-2">Hello, world!</div>
```

For other integrations and full usage guides, visit the [Tailwind CSS documentation](https://tailwindcss.com).

## Repository structure

| Area | Path | Purpose |
| --- | --- | --- |
| Core | [`packages/tailwindcss`](packages/tailwindcss) | CSS framework and compiler |
| Scanner | [`crates/oxide`](crates/oxide) | Rust source scanning and candidate extraction |
| CLI | [`packages/@tailwindcss-cli`](packages/@tailwindcss-cli) | Command-line tool |
| Vite plugin | [`packages/@tailwindcss-vite`](packages/@tailwindcss-vite) | Vite integration |
| PostCSS plugin | [`packages/@tailwindcss-postcss`](packages/@tailwindcss-postcss) | PostCSS integration |
| Integration tests | [`integrations`](integrations) | Tests for the CLI, build-tool integrations, and other packages |
| Playgrounds | [`playgrounds`](playgrounds) | Example projects for testing changes |

## Contributing

Read the [contributing guide](.github/CONTRIBUTING.md) for requirements, setup, testing, and the pull request process before submitting a change.

For help, best practices, or feature ideas, join the [GitHub discussions](https://github.com/tailwindlabs/tailwindcss/discussions).

## License

MIT, see [LICENSE](LICENSE).
