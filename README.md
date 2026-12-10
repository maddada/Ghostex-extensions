# Ghostex Extensions

Ghostex Extensions is the public, reviewed catalog for extensions that run in
[Ghostex](https://github.com/maddada/Ghostex). Each extension lives in its own
folder, declares its capabilities in `ghostex-extension.json`, and ships the
exact code Ghostex will run.

Extensions can provide responsive web interfaces in one or more placements
(`view`, `chat-bar`, `popup`, or `modal`) or run a command in a real Ghostex
terminal pane. Web interfaces are backed by one of three server declarations:
Ghostex's built-in static file server (`server.static`), an extension-owned
command server (`server.command`), or a fixed remote URL Ghostex opens directly
in the view (`server.url`). A `server.url` must be absolute and use `https`
unless its host is loopback, and it carries no `cwd`, `readiness`, or `install`.

## Repository layout

```text
extensions/<extension-id>/
├── ghostex-extension.json
├── icon.svg
├── README.md
├── CHANGELOG.md
├── metadata/
├── dist/
└── src/
```

- `schemas/ghostex-extension.schema.json` is the canonical manifest schema.
- `schemas/ghostex-sidebar-panel.schema.json` is the panel document a sidebar
  extension sends; Ghostex draws it in the sidebar or a side panel.
- `templates/` contains complete starting points for static web, command-server,
  terminal-pane and sidebar extensions.
- `tooling/new-extension.mjs` creates an extension from a template and sets its
  folder and manifest id together.
- `tooling/validate.mjs` validates manifests (and a sidebar extension's panel
  files) without third-party dependencies; `--panel <file>` checks one panel.
- `extensions/` contains published extensions, one kebab-case folder per id.
- `tooling/store-featured.json` lists the extensions Ghostex's Settings >
  Extensions > Staff picks shows first, in order; `"new": true` gives one a New
  pill.

The manifest `name` must exactly match its folder name. Extension icons are
author-provided SVG files. Store screenshots (PNG, JPEG, GIF or WebP) belong in `metadata/`; the
catalog build publishes them as files of the store release; audited
source belongs in `src/`; the self-contained runnable output belongs in
`dist/`. A `server.url` extension ships no code, so it has neither `src/` nor
`dist/` — only the manifest, icon, README, and changelog.

## Community themes

`themes/` holds the themes of Ghostex's Settings > Themes > Community themes, one
kebab-case folder per theme:

```text
themes/<theme-id>/
├── ghostex-theme.json   the name, author, description, mode and file names
├── theme.json           the theme's settings, { "key": "value" }
├── preview.webp         the picture on its card
└── art.webp             the picture behind the window (optional)
```

A theme is settings and pictures only; nothing in its folder runs. It may set the
colours, Colourfulness, terminal palette and background choices listed in
`tooling/theme-settings.mjs`, for its own mode (a dark theme leaves light mode
alone). Ghostex checks the same list again before it shows or applies a theme,
and checks each picture against the hash in the catalog.

A value is plain text with nothing invisible in it, a card picture is at most
128 KB and 1280 pixels a side, an artwork at most 2 MB and 4096 pixels a side,
and the catalog holds up to 300 themes.

- `schemas/ghostex-theme.schema.json` describes the manifest.
- `tooling/validate-themes.mjs` checks every theme folder.
- `tooling/ghostex-values.json` holds what only Ghostex knows (its terminal
  palette names, its own artworks, each number's range and step), so a
  misspelled palette is refused here; refresh it from a Ghostex checkout with
  `node tooling/update-ghostex-values.mjs <path>` when Ghostex adds one.
- `themes/order.json` is the order the page shows them in.
- `tooling/build-catalog.mjs` writes `catalog-themes.json` and the pictures into
  the `store` release. It is a catalog of its own, so the extension stores never
  see a theme.

### Sharing a theme

In Ghostex, save your look under Settings > Themes > Your themes, open its menu
and choose **Submit to Community themes…** (or run `ghostex theme submit`). Ghostex
opens a filled-in [Community theme issue](../../issues/new?template=community-theme.yml)
here; paste a screenshot of your window into it and press Create. The screenshot
is only for the review.

Maintainers turn an accepted issue into a theme folder with
`node tooling/theme-from-issue.mjs <issue number>`, add its picture, and merge.
Merged themes show in Ghostex on its next catalog refresh, with no app update.

## Create an extension

Use the scaffolder so the extension folder and manifest `name` are created with
the same id:

```sh
node tooling/new-extension.mjs static my-extension
```

The available templates are `static`, `command-server`, `terminal`, and
`sidebar` (Ghostex 11.8 and newer). The
command refuses invalid ids and existing destination folders. After creation,
replace the template metadata and implementation, then validate the manifest:

```sh
node tooling/validate.mjs extensions/my-extension/ghostex-extension.json
```

## Validate an extension

```sh
node tooling/validate.mjs extensions/my-extension/ghostex-extension.json
```

With no arguments, the validator checks every manifest under `templates/` and
`extensions/`.

## Publishing

Publishing follows a fork-and-pull-request workflow. Open a PR and apply exactly
one of the `new`, `update`, or `urgent` labels. Review covers the source,
permissions, bundled output, dependencies, and supply-chain integrity. Merging
to `main` publishes the extension: CI validates and rebuilds it, substitutes
`{PR_MERGE_DATE}` in the published changelog, creates a versioned zip and
SHA-256 digest, and updates the catalog consumed by Ghostex.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full review and security rules.

## License

This repository is available under the [MIT License](LICENSE). Individual
extension authors must ensure everything they submit can be redistributed
under compatible terms.
