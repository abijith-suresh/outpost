# @outpost/design

Private workspace package with the design tokens and fonts shared by `apps/website` and `apps/manager`.

`tokens.css` defines every colour either app uses: the light palette (`--paper`, `--ink`, …) and graphite (`--graphite-*`), the one dark palette. The manager maps both to its roles with `light-dark()`; the light-only website uses graphite for terminals and dark bands. `npm run check:tokens -w @outpost/manager` rejects raw colours in manager CSS outside `:root`.

```css
@import "@outpost/design/fonts.css";
@import "@outpost/design/tokens.css";
```

The daemon serves WOFF2 fonts. See [fonts/](fonts) for the SIL Open Font Licenses for IBM Plex and Instrument Serif.
