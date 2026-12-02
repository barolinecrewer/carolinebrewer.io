# carolinebrewer.io

Caroline Brewer's personal homepage, built with [Astro](https://astro.build) and
[Bun](https://bun.com), deployed to GitHub Pages by Actions on every push to
`main`.

## Structure

- `src/pages/index.astro` — the homepage
- `src/pages/contributions/[...page].astro` — static Field Notes archive (12 per page)
- `src/components/` — Header, Hero, Feed, Footer, Badge, Milo, Icon
- `src/styles/tokens.css` — the Caroline Brewer v2 design system (colors, type,
  spacing, grain, Milo mask recipe). Ported from the design handoff; change only
  when the design system changes.
- `src/lib/github.ts` — fetches and shares one Field Notes list per build
- `public/fonts/`, `public/milo/` — webfonts and the Milo illustration assets

The design reference lives in `design_handoff/` (prototype HTML, screenshots,
original tokens) on the machine it was unpacked on. It is gitignored reference
material, not part of the build or the repo.

## Local preview

```bash
just dev     # astro dev server
just build   # static build into dist/
just preview # serve the built site
just clean   # remove dist/ and .astro/
```

Field Notes combines GitHub's public events with paginated REST Search results
for authored public PRs and issues, plus public repo creation dates. Search
reaches beyond the Events API's retention window without requiring a separate
credential, but doesn't reconstruct old pushes, releases, or PR reviews.
Search returns at most 1,000 results per query.

`just dev` and CI supply `GITHUB_TOKEN`. Without a token, GitHub applies its
unauthenticated rate limits. If a source is unavailable, the build uses what
the other sources return, or shows the empty state when none return notes.

To smoke-test the populated archive, run `GITHUB_TOKEN="$(gh auth token)" just build`
then `bun scripts/check-contributions.mjs`. Run `bun test` for the events pagination
regression test.

## Deploy

Actions runs on pushes to `main` and on a daily cron to refresh Field Notes.
It installs with Bun, builds, and publishes `dist/` via
GitHub Pages. `public/CNAME` sets the custom domain `carolinebrewer.io`.
