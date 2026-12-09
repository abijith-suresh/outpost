# @outpost/design

Private workspace package with the design tokens and fonts shared by `apps/website` and `apps/manager`.

```css
@import "@outpost/design/fonts.css";
@import "@outpost/design/tokens.css";
```

Fonts are woff2 only, because the manager's packaged asset allow-list accepts no other font format. IBM Plex and Instrument Serif are under the SIL Open Font License; see `fonts/`.
