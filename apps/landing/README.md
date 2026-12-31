# @openaxe/landing

The OpenAxe site at <https://openaxe-site.pages.dev>: home, features, downloads,
the user and developer guides at `/docs`, the blog and the changelog. It's
[Astro](https://astro.build) with static output, styled
with `@openaxe/ui` tokens and components. The plan is
[docs/plans/landing-overhaul.md](../../docs/plans/landing-overhaul.md).

## Commands

Run from the repo root (or drop `--filter` inside this folder). Astro needs
Node ≥ 22.23.4; `.node-version` pins 24.

| Command                                              | What it does                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `pnpm --filter @openaxe/landing dev`                 | Dev server.                                                                                          |
| `pnpm --filter @openaxe/landing build`               | `prebuild` refreshes release & GitHub data, then `typecheck`, then `astro build` to `dist/`.         |
| `pnpm --filter @openaxe/landing typecheck`           | `astro sync` + `tsc` (no `astro check`: it doesn't support TypeScript 7).                            |
| `pnpm --filter @openaxe/landing preview`             | Serves `dist/`.                                                                                      |
| `pnpm --filter @openaxe/landing test:run`            | Runs the landing Vitest suite (manifest, tours, effects, blog posts, release matrix, media scanner). |
| `pnpm --filter @openaxe/landing fetch:releases`      | Refreshes `src/generated/releases.json` (falls back to the snapshot offline).                        |
| `pnpm --filter @openaxe/landing fetch:github`        | Refreshes `src/generated/github.json` (stars, contributors, epics; keeps committed data offline).    |
| `pnpm --filter @openaxe/landing media:audit`         | Audits manifest screenshots, landing spots, demo videos, and unillustrated docs pages.               |
| `pnpm --filter @openaxe/landing capture:screenshots` | Captures full-page and `[data-tour]` component screenshots via Playwright + `sharp`.                 |
| `pnpm --filter @openaxe/landing build:mockups`       | Rebuilds the device mockups from the app screens already taken.                                      |
| `pnpm --filter @openaxe/landing capture:videos`      | Records automated demo videos into `public/media/`.                                                  |
| `pnpm promo`                                         | Makes the promo videos for social media into `promo/` ([below](#promo-video)).                       |

A build rewrites `src/generated/releases*.json` from GitHub. Don't commit
those changes unless you mean to update the snapshot.

## Layout

- `src/pages/`: one file per route. `releases-data.json.ts` and `robots.txt.ts`
  are generated files, not pages.
- `src/layouts/Base.astro`: the shell every page uses (theme bootstrap, SEO,
  header, footer).
- `src/components/`: `Seo`, `SiteHeader`, `SiteFooter`; `home/` holds one
  component per home-page section.
- `src/islands/`: the React islands: `RoomsShowcase` (interactive 6-room
  channel selector with optional demo video playback), `SignalRack`
  (`client:visible`), `DownloadPicker` (`client:load`), `MobileNav`
  (`client:media`, narrow screens only). `src/heroVisual/` holds the interactive
  hero knob (`HeroVisual.tsx`, `client:only`) and the Three.js Cymatics
  backdrop (`CymaticsBand.tsx`). Everything else is static HTML.
- `src/content/features/`: one Markdown file per feature page (`/features/<file>`),
  with its title, description, view, screenshot and highlights in frontmatter
  (schema in `src/content.config.ts`). `src/pages/features/[slug].astro` renders
  them through `src/layouts/Feature.astro`; the effects page adds a table of
  every control, generated from the app's param schema (`src/lib/params.ts`).
- `src/pages/og/`: sharing cards, one PNG per page (the home page's is
  `/og-image.png`), drawn at build time by `src/lib/og.ts` (satori + sharp,
  JetBrains Mono from `@fontsource`). `src/lib/ogCards.ts` decides what each card
  says and shows: features, docs and posts come from their content, and **a new
  page of any other kind needs an entry in its `PAGES`**, or the build fails. Open
  `/og-preview` on the dev server to see them all. The build also writes
  1080×1080 and 1080×1920 versions of the home and feature cards for social posts
  (`/og/social/<name>-square.png`, `-tall.png`) and `/og/github.png`, which a
  maintainer uploads under **Settings → Social preview** on GitHub.
- `src/content/docs/`: the user guide, served by
  [Starlight](https://starlight.astro.build) at `/docs` (`help.md` →
  `/docs/help`; `src/lib/docs.ts` adds the prefix). A new page needs an entry
  in the `sidebar` list in `astro.config.mjs`. Use `:::note`, `:::tip`,
  `:::caution` and `:::danger` for callouts, and `.mdx` when a page needs a
  component (`DocCards` for section pages). Search is Pagefind; it only works
  on a build (`build` then `preview`), not in `dev`.
  - Each effect has `effects/<kind>.mdx` (listed from the folder, ordered by
    `sidebar.order`), whose controls table is `<EffectParams kind="…" />` from
    the app's param schema. `effects.test.ts` fails when an effect has no page.
  - Each in-app guided tour has one page, mapped in `src/data/tourDocs.ts`.
    `src/generated/tours.json` is written from the app's `TOUR_CATALOG` by
    `node scripts/sync-landing-docs.mjs` (`--check` runs in CI), and
    `tourDocs.test.ts` fails when a tour has no page.
  - `docs/dev/` is the developer guide. Its `.md` files are copies of repo
    docs (`AGENTS.md`, `ARCHITECTURE.md`, `CONTRIBUTING.md`,
    `THIRD_PARTY_NOTICES.md`, some of `docs/` and package READMEs) written by
    the same script, which rewrites their links; edit the source, never the
    copy. Prettier skips them (`.prettierignore`). The hand-written pages
    next to them are `.mdx`.
  - The docs are two guides, each a top-level group of the sidebar in
    `astro.config.mjs`: the user guide and the developer guide (`docs/dev/`).
    `src/starlight/routeData.ts` shows a page only its own guide's sidebar and
    keeps previous/next inside it; `Sidebar.astro` and `GuidePicker.astro` (on
    both overviews) switch between them.
  - `src/lib/rehypeA11y.ts` makes Markdown tables keyboard-scrollable and
    labels task-list checkboxes, on every docs page.
- `src/starlight/`: the Starlight overrides that give the docs the site's look:
  the site header with search, the LED sidebar, page title, HardwareButton
  pagination, the site footer and the shared theme toggle. Starlight's colours
  and type are mapped to `@openaxe/ui` tokens in `src/styles/docs.css`, which
  also draws callouts as the design system's `Callout`. Starlight is pinned to
  a minor (`~`) because overrides can break across minors: after bumping it,
  check one docs page on a wide and a narrow screen.
- `src/content/faq/`: the FAQ, one Markdown file per question. The home page
  renders it and builds its `FAQPage` JSON-LD from the same files.
- `src/data/`: `site.ts` (URLs, version, nav, footer), `stats.ts`,
  `platforms.ts`, `rooms.ts`, `releases.ts`. The site's own
  address lives only in `astro.config.mjs` (`site`).
- `src/lib/`: pure logic with Vitest tests (`pnpm --filter @openaxe/landing test:run`):
  release assets → download matrix, OS detection, Markdown → plain text.
- `src/styles/global.css`: tokens from `@openaxe/ui`, base elements and
  prose for the site's own pages. `layout.css` holds the variables and layout
  helpers it shares with the docs (`docs.css`), which must not get the site's
  element rules: Starlight styles Markdown in CSS layers that any unlayered
  element rule would override. Component styles are scoped (`<style>` in `.astro`, CSS modules in
  islands).
- `src/assets/screenshots/`: app screenshots tracked in
  `src/data/mediaManifest.json`, resized and converted to AVIF/WebP at build by
  `astro:assets`. `scripts/capture-screenshots.mjs` writes them here; the
  **Landing — screenshots** workflow runs it on macOS and opens a PR with the
  result.
- `src/assets/devices/`: the app at Mac, iPad and iPhone sizes, taken by
  `capture-screenshots.mjs --group=devices`. `scripts/build-device-mockups.mjs`
  puts them in the frames drawn in `scripts/device-frames.mjs` and writes the
  transparent `src/assets/screenshots/device-*.webp`. Show them with
  `DeviceShot.astro`, never inside a `ScreenshotFrame`, and say "in the browser"
  beside a phone or tablet: these shots show the web app, not the Android app.
- `public/`: copied as is, including `_redirects` and `public/media/` (recorded
  demo videos rendered with `src/components/DemoVideo.astro`).

### Media Capture Studio & media workflow

- **Audit coverage:** `pnpm --filter @openaxe/landing media:audit` runs
  `scripts/scan-media-spots.mjs` across manifest shots, homepage/feature/blog
  landing spots, demo videos, and docs sections.
- **In-app Media Studio (dev only):** run `pnpm dev` and press `Alt+Shift+M`
  (or open `?media-studio=1`) to capture screenshots or record WebM/MP4 videos
  directly from the live app and save/apply them to manifest spots, homepage
  sections (`Hero.astro`, `Rooms` in `src/data/rooms.ts`, `CaptureSteps.astro`),
  feature pages, blog covers, or docs sections via
  `apps/web/src/dev/mediaStudioPlugin.ts`.

### Numbers come from the app

Never type a count (block types, effects, grid size) into copy. `src/data/stats.ts`
reads them from the app's own registries, and `SignalRack` renders the app's
`paramSchema`, so the site can't drift from what ships. This is why the landing
imports from `apps/web/src`: keep those modules free of the `@/` alias (the
landing maps `@/` to its own `src`).

## Promo video

`pnpm promo` builds the app, records it and writes `promo/openaxe-promo-{landscape,vertical,square}.mp4`
(1920×1080, 1080×1920 and 1080×1080) with a `.jpg` cover for each. The folder is not committed. Run it
again after a visual change to get the new look.

- **What it shows** is in `scripts/promo.config.mjs`: captions, shot order, seconds, visuals and the demo guitar.
- **How a shot drives the app** is in `ACTIONS` in `scripts/make-promo.mjs`.
- `pnpm promo --format=vertical` makes one format, `--shots=2,5` records only those shots again, and
  `--text-only` redraws the captions over the last recording.
- `--di=take.wav` plays your own dry guitar through the rig; `--sound=mix.wav` uses finished audio instead.

It needs ffmpeg and a GPU. Leave the computer alone while it records: a busy GPU drops frames.

## Writing a blog post

1. Add `src/content/blog/YYYY-MM-DD-slug.md` (or `.mdx` to use components).
   The slug becomes the URL, `/blog/slug`, and the date must match the `date`
   field (`src/data/blogPosts.test.ts` checks).
2. Frontmatter (the schema is in `src/content.config.ts` and is strict, so a
   misspelt field fails the build):

   ```yaml
   ---
   title: Train your own NAM capture in the browser # at most 90 characters
   description: One or two sentences, at most 160. # meta description and lead
   date: 2026-12-19
   updated: 2027-01-05 # optional
   tags: [capture, guide] # lowercase-with-hyphens, at most 5; each gets /blog/tags/<tag>
   cover: ../../assets/screenshots/feature-capture.webp # optional; also the link preview
   coverAlt: What the cover shows # required with a cover
   draft: true # optional; drafts show on the dev server only
   discussion: https://github.com/pauloedspinho20/OpenAxe/discussions/123 # optional
   ---
   ```

3. Write the post in plain Markdown. Starlight's `:::note` asides don't work
   here; use a blockquote. Link to the guide (`/docs/...`) for how-to detail,
   and don't type counts (see above): a post outlives the number.
4. `pnpm dev` and open `/blog`. Publishing is merging: the post gets its page,
   an RSS item, a sitemap entry, a search entry and a link-preview image.

No release posts: releases are on `/changelog`, which `src/pages/changelog.astro`
builds from the repo's `CHANGELOG.md` at build time.

## Contracts other code depends on

- **`/releases-data.json`** is `src/generated/releases.json`, byte for byte. The
  web app's update check fetches it cross-origin (`VITE_LANDING_URL`); Cloudflare
  Pages serves static files with `access-control-allow-origin: *`.
- **Old URLs** 301 through `public/_redirects`: `/releases.html → /download`,
  `/vendors.html → /docs/dev/licenses`, `/index.html → /`.
- **`openaxe-theme`** in `localStorage` holds the theme (`dark`/`light`); the
  inline script in `Base.astro` applies it before first paint.

## Deploys

There are two, both to the Cloudflare Pages project `openaxe-site`:

1. **Cloudflare's git build** (the "Cloudflare Pages: openaxe-site" check on
   PRs, and preview URLs like `https://<branch>.openaxe-site.pages.dev`). Its
   root directory is `apps/landing`, but it builds a full clone with the pnpm
   workspace installed, so imports from `packages/ui` and `apps/web` resolve.
   It reads the Node version from `.node-version`.
2. **`release.yml`'s `landing` job**, after each tagged release: runs
   `pnpm --filter @openaxe/landing build` against the fresh R2 manifest and
   deploys `apps/landing/dist` with wrangler.

`pages.yml` only builds (and uploads a PR preview artifact); it doesn't deploy.
