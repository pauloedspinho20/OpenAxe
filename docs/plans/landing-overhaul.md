# Landing overhaul: development plan

Status: planned · 2026-12-18 · scope: `apps/landing`, plus small additions to `packages/ui`, `apps/web`, `scripts/` and CI.
Tracking: epic issue + one sub-issue per phase (see §11).

The landing (`openaxe-site.pages.dev`) is the front door to OpenAxe. Today it
describes an older product, hides most features behind tabs, speaks to
developers before players, and has nowhere for docs or news. This plan rebuilds
it as a static Astro site on Cloudflare Pages: a clear home page, one page per
feature, user and developer docs, a blog and a changelog, all written as files
in the repo and drawn with the `@openaxe/ui` hardware components.

---

## 1. Decisions

| Topic          | Decision                                                                                                                                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Framework      | **Astro**, static output (`output: 'static'`), deployed to Cloudflare Pages with no adapter. Islands for interactive parts (React, `@openaxe/ui`).                                                                  |
| Docs engine    | **Starlight**, fully re-skinned: its header, sidebar, search, pagination, page title, theme select and footer are replaced with OpenAxe components.                                                                 |
| Domain         | **Stay on `openaxe-site.pages.dev`** for now. One `site` value in `astro.config.mjs`; no host is written anywhere else, so moving later is a one-line change.                                                       |
| Deploy paths   | **Keep both**: Cloudflare's git-connected build (root `apps/landing`, automatic PR previews) and `release.yml`'s wrangler deploy. The site must build from `apps/landing` alone.                                    |
| Developer docs | **Stay in the repo** (`ARCHITECTURE.md`, `CONTRIBUTING.md`, `docs/*.md`) and are copied into the site by `scripts/sync-landing-docs.mjs`; copies committed; `--check` in CI.                                        |
| Vendors page   | **Folded into dev docs** at `/docs/dev/licenses`; `/vendors.html` 301s there.                                                                                                                                       |
| Blog           | Hand-written posts only. **No release posts**: releases live on `/changelog` (rendered from `CHANGELOG.md`). **No comments**: each post links to GitHub Discussions/issues.                                         |
| Analytics      | **Cloudflare Web Analytics** on the landing only (cookieless, no personal data). The app stays telemetry-free. Disclosed on a `/privacy` page and in the footer.                                                    |
| Languages      | **English only**, with i18n-ready routing (Starlight `defaultLocale: 'root'`, no locale prefix) so languages can be added later.                                                                                    |
| Hero           | **Keep #662's `LogoKnob` + Cymatics hero** and add a current rig screenshot rising from the bottom of the first screen.                                                                                             |
| Themes         | **Not a selling point.** No finish comparison slider or "Carbon or Aluminum" section; screenshots are dark only. A small light/dark toggle stays in the header, and every component must still work in both themes. |
| Controls       | **Hardware components everywhere**: `HardwareButton` for every button and CTA (with link support added, §4.1), `Led`, `Chip`, `Panel`, `Meter`, `HardwareKnob`/`LogoKnob`. No `ox-btn`/`ox-card` re-skins.          |
| Old code       | Delete freely where the new design is better (§5). Nothing from the current page is kept for its own sake.                                                                                                          |

## 2. Depends on

- **#662 `feat/knob-logo`** (open): new logo, `LogoKnob`, Machined wordmark,
  `--brand-gold`, the knob + Cymatics hero (`apps/web/src/visuals/hero`, mounted
  by `apps/landing/src/heroVisual/`), generated icons, new `og-image.png`, fixed
  `capture-screenshots.mjs`. It rewrites large parts of `index.html`,
  `style.css`, `main.ts` and `vite.config.ts`. **Phase 0 and 1 start after it
  merges.**
- **#670 `feat/help-tours`** (open): the CAPTURE, audio-io, block-details,
  synth and camera-control tours, and wider theory/tabs/player/settings tours.
  Its `TOUR_CATALOG` is the outline of the user guide (one page per tour).
  **Phase 9 starts after it merges.**

## 3. Problems this fixes

**Content**

- LEARN no longer exists (the app has RIG, THEORY, TABS, PLAYER, VISUALS,
  CAPTURE), but the hero, a section, the FAQ and the FAQ JSON-LD still sell it.
- CAPTURE (train a `.nam` in the browser), THEORY, set lists, camera control,
  Mixer/EQ/RTA and per-block presets are missing.
- Numbers contradict each other: "0 ms added DSP latency" vs "~15 ms RT" vs
  "<5 ms RT"; 15 vs 18 vs 26 blocks. None come from code.
- iOS/Android chips sit next to shipping platforms as if available.

**Structure and design**

- One 1,500-line `index.html` + 2,660-line `style.css`; header, footer and
  `<head>` copied by hand into `releases.html` and `vendors.html`.
- The nav hides behind "Menu" even at 1200 px.
- Copy is written for developers (`extern "C"`, lock-free, C++20, iPlug2 in the first screens).
- Core content sits in tabs that most visitors never open and search engines weigh less.
- Slide-deck kickers ("05 · Cross-Platform Architecture").
- Local re-skins (`ox-btn`, `ox-card`, `ox-badge`) instead of the design system.

**SEO**

- Three indexable URLs; nothing that can rank for "train NAM model",
  "free NAM plugin", "guitar to MIDI synth", "Guitar Pro tab player online".
- Hosts hardcoded in three HTML files and a hand-written sitemap without `lastmod`.
- FAQ written twice by hand (HTML + JSON-LD), already drifted.
- One OG image for every page; `meta keywords`; no breadcrumbs, articles, RSS or internal links.

## 4. Architecture

### 4.1 Stack

- **Astro** (latest major), `output: 'static'`, `trailingSlash: 'never'`,
  `build.format: 'directory'`, `site: 'https://openaxe-site.pages.dev'`.
- **@astrojs/react** for islands and for rendering `@openaxe/ui` components to
  static HTML at build time (no client JS unless the component is interactive).
- **@astrojs/starlight** for `/docs`, re-skinned (§7).
- **@astrojs/mdx**, **@astrojs/sitemap**, **@astrojs/rss**, **astro:assets**
  (AVIF/WebP, sized images), **Pagefind** (bundled by Starlight; also indexes blog).
- **OG images** generated at build time (`astro-og-canvas` or satori +
  resvg) in the dark theme.
- Existing Vite plugins move into `astro.config.mjs` → `vite.plugins`:
  `emit-releases-manifest` (as an Astro integration hook or an endpoint
  `src/pages/releases-data.json.ts`), `inject-version` (replaced by importing
  the version in the `Seo` component), the `--mw-*` media-var replacement.
- `prebuild` → `scripts/fetch-releases.mjs` (with `releases.fallback.json`) unchanged.

**Must stay byte-compatible:** `/releases-data.json` (URL, shape, CORS). The web
app's update check reads it. A Playwright test pins this (§10).

**Cloudflare git build:** it runs from `apps/landing`, but on a full clone with
the workspace installed: the hero already imports `apps/web/src/visuals/hero`
and the build passes. So build-time reads of the repo work. Repo-root content
(dev docs, `CHANGELOG.md`, `param_schema.json`, `licenses/`, `TOUR_CATALOG`
ids) is still synced into `apps/landing/src/` by root scripts with a `--check`
in CI. That's for reviewable diffs and a stable content schema, not because the
build couldn't reach it. `apps/landing/README.md` documents both deploy paths.

### 4.2 `@openaxe/ui` additions (design system first)

| Change                         | Why                                                                                                                                                      |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`HardwareButton` link mode** | Add `href` (+ `target`, `rel`, `download`): renders an `<a>` with the same look. CTAs and nav are links (crawlable, middle-click, no JS). Tests + story. |
| **`HardwareButtonGroup` nav**  | Reuse `ButtonGroup` for the header nav and the download OS switch; add `aria-current="page"` styling if missing.                                         |
| **`ScreenshotFrame`**          | Device/rack frame around an app screenshot (dark screenshots only). Used by home, features, docs, blog.                                                  |
| **`RackCard`**                 | Card with a `Panel` chassis, screws, `Led` status and a title row. Replaces `ox-card`.                                                                   |
| **`StatusLed` + label**        | `Led` + text for Live / Beta / Planned availability (green / amber / off). Replaces `ox-badge` states.                                                   |
| **`Callout`**                  | Note / tip / warning panel with an `Led`, for docs and posts.                                                                                            |
| **`Kbd`**                      | Keycap for shortcut docs.                                                                                                                                |

All get stories, unit tests and must pass `check-accent-usage.mjs`.

### 4.3 Site map

```
/                          Home
/features                  Overview of every feature
/features/rig              Grid, cabling, splitters, mixers, sends/returns
/features/amps-and-cabs    NAM amps & pedals, cab IRs, Tone3000
/features/effects          Effects (generated from param_schema.json)
/features/synth            Guitar/MIDI synth
/features/capture          Train your own .nam (WAV pair or re-amp; WebGPU/CPU)
/features/theory           Scales, chords, progressions, ear training
/features/tabs             Guitar Pro / MusicXML / MIDI / AlphaTex, editor, print, video export
/features/player           Backing tracks, speed, pitch, A-B loops, set lists
/features/visuals          Audio-reactive WebGPU scenes, recording
/features/control          MIDI Learn, scenes, presets, tuner, camera control
/download                  OS-detected download + every build (replaces /releases.html)
/changelog                 From CHANGELOG.md
/docs/…                    User guide
/docs/dev/…                Developer guide (incl. /docs/dev/licenses)
/blog, /blog/<slug>        Posts; /blog/tags/<tag>; /rss.xml
/privacy                   What the site and the app collect (site: CF Web Analytics; app: nothing)
/404
/releases-data.json        Unchanged
```

`public/_redirects`: `/releases.html /download 301`, `/vendors.html /docs/dev/licenses 301`, `/index.html / 301`.

### 4.4 Repo layout

```
apps/landing/
  astro.config.mjs
  README.md                       # how to run, content how-to, CF build config
  src/
    content.config.ts             # collections: blog, docs (Starlight), features, faq
    content/
      blog/YYYY-MM-DD-slug.md(x)
      docs/…                      # user guide (hand-written)
      docs/dev/…                  # synced from repo (do not edit; header says so)
      features/*.md
      faq/*.md
    generated/                    # written by scripts, committed, --check in CI
      releases.json  releases.fallback.json
      changelog.md                # from CHANGELOG.md
      licenses.json               # from licenses/ + THIRD_PARTY_NOTICES.md
      tours.json                  # tour ids from TOUR_CATALOG
    data/
      site.ts                     # nav, footer links, app URL
      stats.ts                    # counts from the app's own registries — the only place counts come from
      platforms.ts                # feature × platform availability
    components/                   # .astro components (static)
    islands/                      # React: hero visual, signal rack, download picker
    layouts/                      # Base, Page, Feature, Post
    starlight/                    # Starlight overrides
    styles/                       # global.css (tokens import, prose), no page CSS
    pages/
  public/  _redirects  robots.txt  brands/  icons/
  src/assets/screenshots/         # optimised by astro:assets (AVIF/WebP, srcset)
  scripts/ fetch-releases.mjs  capture-screenshots.mjs
scripts/
  sync-landing-docs.mjs           # dev docs, changelog, licenses, tours → apps/landing/src
```

Block data and counts are **imported from `apps/web`**, not copied: `SignalRack`
uses the app's `paramSchema`, `knobTaper` and `blockOptions`, and `stats.ts`
reads `PALETTE_BLOCK_KINDS`, the block registry and `gridConfig`. Phase 2
first planned a `gen-landing-blocks.mjs` → `generated/blocks.json` step; a JSON
copy would lose the formatters and per-value visibility, needs its own drift
check, and isn't required because both deploy paths build from the full repo.

## 5. Delete / replace / keep

| Current                                                                             | Fate                                                                                                                                |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `index.html`, `releases.html`, `vendors.html`                                       | **Delete.** Replaced by Astro pages + layouts.                                                                                      |
| `src/style.css` (2,660 lines)                                                       | **Delete.** Tokens from `@openaxe/ui`, component CSS modules, one small `global.css` (prose, layout).                               |
| `src/nav.ts` (popover menu)                                                         | **Delete.** `SiteHeader` + `MobileNav` (`Drawer`).                                                                                  |
| `src/tabs.ts`                                                                       | **Delete.** No tabbed content; the download picker uses `ButtonGroup`.                                                              |
| `src/theme.ts`                                                                      | **Replace** with a small `ThemeToggle` (icon-only HardwareButton), same `openaxe-theme` key and no-flash inline script.             |
| `src/finishCompare.ts`, "full rig in Carbon or Aluminum" section, light screenshots | **Delete.** Themes are not marketed.                                                                                                |
| `src/releases.ts` (553 lines, HTML strings)                                         | **Replace** with `DownloadPicker` island + static `ReleaseList`; semver/asset logic moved to `src/lib/releases.ts` with unit tests. |
| `src/vendors.ts`, `src/vendorsData.ts`                                              | **Replace** with `/docs/dev/licenses` from `generated/licenses.json` (+ brand marks).                                               |
| `SignalArchitecture.tsx` + `signalBlocks.ts` (1,025 lines)                          | **Rebuild** as `SignalRack` island: real `HardwareKnob`/`HardwareButton`/`Led`/`Meter`, block data from the app's `paramSchema`.    |
| `src/heroVisual/` (from #662)                                                       | **Keep**, mounted as an island (`client:visible`, respects reduced motion).                                                         |
| Spec strip, arch diagram, platform cards, kickers, OSS cards                        | **Delete.** Replaced by `PlatformMatrix`, `OpenSourcePanel`.                                                                        |
| `public/brands/*`, `icons/*`, `og-image.png`, `manifest.webmanifest`, `humans.txt`  | **Keep** (icons/OG from #662's generator). `sitemap.xml` **deleted** (generated).                                                   |
| `scripts/fetch-releases.mjs`, `capture-screenshots.mjs`                             | **Keep**, extended (§8).                                                                                                            |

## 6. Pages and components

### 6.1 Global

- **`Seo`**: title template `%s · OpenAxe`, description (required), canonical
  from `site`, OG/Twitter with the per-page generated image, JSON-LD slot,
  `noindex` for drafts/404, version from `package.json`.
- **`SiteHeader`**: `Wordmark` (inline, version, BETA) · nav as `HardwareButton`
  links (Features, Docs, Blog, Download) with `aria-current` · GitHub icon
  button · small `ThemeToggle` · primary CTA **Open the app** (`variant="accent"`).
  Inline from 900 px; below that, a menu `HardwareButton` opens `MobileNav` (`Drawer`).
- **`SiteFooter`**: product, docs, community, legal (Privacy, Licenses, GPLv3)
  columns; "No accounts · the app sends nothing · this site uses cookieless
  Cloudflare Web Analytics".
- **`Breadcrumbs`** (+ `BreadcrumbList` JSON-LD) on every non-home page.
- **`AppLink`**: builds app URLs (`?view=capture` deep links) from one constant.

### 6.2 Home

1. **Hero**: benefit headline, one-sentence sub-line, `HardwareButton` CTAs
   **Play in your browser** (accent) and **Download for {OS}** (detected,
   falls back to `/download`), "no account · no install · GPLv3" line,
   availability `StatusLed`s (Web, macOS, Windows, Linux, VST3/CLAP/AU live;
   iOS/Android planned, set apart). Right: #662's knob + Cymatics. Bottom: a
   `ScreenshotFrame` of the rig rising into the fold.
2. **Six rooms, one app**: six `RackCard`s (Rig, Theory, Tabs, Player,
   Visuals, Capture) with screenshot, two lines, link to the feature page.
3. **The rig, up close**: `SignalRack` island.
4. **Capture spotlight**: `CaptureSteps` (record/drop → train → play).
5. **Get started in 3 steps**: `QuickStart` linking to `/docs/getting-started`.
6. **Runs everywhere**: `PlatformMatrix` from `data/platforms.ts`; latency
   numbers labelled as targets, from one place.
7. **Free and open**: `OpenSourcePanel` (GPLv3, local-first, contributors, GitHub).
8. **From the blog**: `LatestPosts` (3).
9. **FAQ**: `FaqList` from the `faq` collection; `FAQPage` JSON-LD from the same files.

### 6.3 Feature pages

`layouts/Feature.astro` + `src/content/features/*.md` (frontmatter: title,
description, view id, hero screenshots, related docs, order). Sections: hero
with `ScreenshotFrame`, 3–5 "what you can do" blocks, "Open in the app" deep
link, "Learn how" links to docs, related features. Effects page renders
`ParamTable`s from the app's `paramSchema` (imported, as `SignalRack` does).

### 6.4 Download, changelog, privacy, 404

- **`/download`**: `DownloadPicker` island (OS tabs as `ButtonGroup`, Desktop /
  Plugin, size, checksum link), install notes per OS (macOS unsigned first
  launch, plugin folders), all releases list (static, from `generated/releases.json`).
- **`/changelog`**: rendered from `generated/changelog.md`, anchor per version.
  As built (#678): parsed from `CHANGELOG.md` at build time instead. The release
  job rewrites `CHANGELOG.md` on `main`, so a committed copy would fail its own
  drift check after every release.
- **`/privacy`**: plain statement of what the site and app collect.
- **`/404`**: search box (Pagefind) + main links.

### 6.5 Interactivity budget

Only these hydrate: hero visual, `SignalRack`, `DownloadPicker`, `MobileNav`,
`ThemeToggle`, Pagefind search. Everything else is static HTML.

## 7. Docs (`/docs`)

**Starlight overrides:** `Header` → `SiteHeader` (with Pagefind search),
`Sidebar` (hardware-styled groups, `Led` for current page), `PageTitle`,
`Pagination` (HardwareButton prev/next), `ThemeSelect` → `ThemeToggle`,
`Footer` → `SiteFooter` + "Edit this page" + last updated, `Search` modal
styled with tokens. Starlight's CSS custom properties are mapped to OpenAxe
tokens in one file. Markdown asides render as `Callout`.

### 7.1 User guide

| Section          | Pages                                                                                                                                | Sources                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- |
| Getting started  | What is OpenAxe · Play in the browser · Install on macOS / Windows / Linux · Install the plugin (+ per-DAW notes) · Your first sound | FAQ, README, `welcome` tour                           |
| Audio setup      | Input & output · Buffer size and latency · Channel routing · No sound / crackles                                                     | `audio-io` tour, `check-channel-modes`, known-issues  |
| The rig          | Grid & cabling · Splitters, mixers, sends/returns · Block details & monitor tap · Undo/redo                                          | `rig`, `grid-routing`, `block-details` tours          |
| Amps & cabs      | Loading `.nam` · Cab IRs · Tone3000                                                                                                  | `tone3000` tour                                       |
| Effects          | One page per effect: generated params + tips                                                                                         | `paramSchema.ts`                                      |
| Synth            | Full guide                                                                                                                           | `docs/synth-guide.md`, `synth` tour                   |
| Presets & scenes | Rig presets, block presets, factory patches, scenes, set lists                                                                       | `scenes-presets` tour                                 |
| Control          | MIDI Learn · Controllers · Tuner · Camera control                                                                                    | `midi`, `camera-control` tours                        |
| Practice         | Theory · Tabs (editor, print, video export) · Player · Keyboard shortcuts                                                            | `theory`, `tabs`, `player` tours, `useMediaShortcuts` |
| Visuals          | Scenes, presets, MIDI Learn, recording, WebGPU requirements                                                                          | `visuals` tour, `visuals/README.md`                   |
| Capture          | Record a WAV pair · Hardware re-amp · Train (WebGPU, CPU, local `nam-full`) · Export                                                 | `capture` tour, `docs/capture-training.md`            |
| Settings         | Each settings tab                                                                                                                    | `settings` tour                                       |
| Your data        | Where data lives per platform · Backups · Migrating from `nam-web-studio`                                                            | AGENTS.md                                             |
| Help             | Troubleshooting · FAQ · Report a bug                                                                                                 | `SUPPORT.md`, known-issues                            |

Every tour id in `generated/tours.json` maps to exactly one docs page
(`tourDocs` map); a test fails if a tour has no page.

### 7.2 Developer guide

Synced from the repo: Architecture · Contributing (DCO, branching) · CI/CD &
releases · Known issues · Capture training internals · Synth internals.
Written for the site: Repo tour · Building each target · Testing · Drift
guards · Core ABI (`api.h`) and adding an export · Param schema · Adding an
effect block · Adding a Visuals scene · Desktop/plugin bridge · Licenses
(generated).

`scripts/sync-landing-docs.mjs`: copies the listed files, adds Starlight
frontmatter, prepends a "generated, edit the source" comment, rewrites repo
links (to site pages when mapped, otherwise GitHub blob URLs). `--check` exits
non-zero on drift. Also writes `tours.json` (and, in phase 7,
`generated/changelog.md`). Add it to the drift-guard list in `AGENTS.md`.

As built (#677): it also syncs `AGENTS.md` (Repo map) and the core, desktop,
plugin and VISUALS READMEs, which cover building each target and adding a
scene better than a rewrite would. Licenses is `THIRD_PARTY_NOTICES.md` synced
as a page rather than cards from a `licenses.json`; the old hand-kept vendor
list (with stale versions) and its brand marks were deleted. Mermaid diagrams
keep their source, with a link to GitHub's drawing.

## 8. Blog

- Files: `src/content/blog/YYYY-MM-DD-slug.md(x)`. Zod schema: `title`,
  `description` (≤160), `date`, `updated?`, `tags[]`, `cover?`, `draft`,
  `discussion?` (GitHub URL). Bad frontmatter fails the build.
- Pages: index (paginated with `Pagination`), post (reading time, prev/next,
  tags, "Discuss on GitHub" link), tag pages, `/rss.xml`.
- SEO: `BlogPosting` JSON-LD, `article:published_time`, own OG image,
  sitemap; drafts excluded from production.
- MDX can embed islands (e.g. an A/B audio player component, `ScreenshotFrame`).
- Launch posts: "Meet OpenAxe", "Train your own NAM capture in the browser",
  "How the 4×10 grid works", "Practise with THEORY, TABS and PLAYER".

**Screenshots:** extend `capture-screenshots.mjs` with a shot list per feature
and per docs page (dark theme only, AVIF + WebP, fixed viewport, tours and toasts
dismissed). A manual `workflow_dispatch` job runs it and opens a PR.

## 9. SEO and analytics

1. `site` set once; canonical, OG, sitemap, RSS derive from it.
2. `Seo` on every page; descriptions required by schemas.
3. Per-page OG images, drawn at build by `src/lib/og.ts` (satori lays out the
   card and outlines the text with a bundled font; sharp rasterizes it).
4. JSON-LD: `SoftwareApplication` + `Organization` (home), `FAQPage`,
   `BreadcrumbList`, `TechArticle` (docs), `BlogPosting`.
5. Sitemap with `lastmod` (git date); `robots.txt` → sitemap; submit to Search
   Console and Bing Webmaster Tools (verification via meta tag in `Seo`).
6. Feature pages each target one plain query in H1/H2.
7. Internal linking: home → features → docs → blog and back; breadcrumbs.
8. `astro:assets` for every image (sizes, AVIF/WebP, lazy below the fold,
   hero preloaded).
9. Remove `meta keywords`, hand-written FAQ JSON-LD, `rel="expect" blocking="render"`.
10. Cloudflare Web Analytics: enable on the Pages project (automatic beacon), or
    the beacon snippet in `Base` layout if automatic injection doesn't cover
    both deploy paths. No cookies, no consent banner needed. `/privacy` explains it.

## 10. Quality gates

In `ci.yml` (landing path filter exists):

- `typecheck` (`astro sync` + the repo's `tsc`, run by `build`: `@astrojs/check`
  requires TypeScript ≤6 and the repo is on 7) + build; landing `lint`, `format:check`.
- `node scripts/sync-landing-docs.mjs --check`.
- Internal link check over `dist/` (lychee `--offline`); external links weekly.
- Vitest for `src/lib/*` (releases logic, stats, tour mapping).
- Playwright smoke: nav + mobile drawer, theme toggle persists, download picker
  per OS, `/releases-data.json` matches the shape the web app reads, old URLs
  redirect (via `wrangler pages dev`), no console errors.
- Lighthouse CI on `/`, `/features/capture`, one docs page, one post: ≥95 all
  categories (mobile), LCP < 2.0 s, CLS < 0.05, home JS ≤ 60 KB excluding
  on-scroll islands. Warn in phase 1–7, enforce in phase 8.
- Accessibility: axe in the Playwright smoke; keyboard path through header,
  drawer, picker, search; `prefers-reduced-motion` honoured.

## 11. Phases (one sub-issue + PR into `dev` each)

| #   | Title                                   | Depends on | Scope                                                                                                                                                                                                                                                          | Done when                                                                                           |
| --- | --------------------------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| 0   | Quick content fixes on the current page | #662       | LEARN → THEORY/TABS/PLAYER, add CAPTURE, honest platform chips, agreeing numbers, inline desktop nav, THEORY/PLAYER/CAPTURE screenshots, drop `meta keywords`.                                                                                                 | The live page matches the 0.20 app.                                                                 |
| 1   | Astro scaffold and deploy parity        | 0          | Astro + React + sitemap; `Base` layout, `Seo`, `SiteHeader`/`SiteFooter` (first cut); port home as-is; `/download`, `/docs/dev/licenses` stub; `_redirects`; releases manifest endpoint; CF git build documented; `HardwareButton` link mode in `packages/ui`. | Both deploy paths green; `releases-data.json` byte-identical; app update check works; old URLs 301. |
| 2   | Component kit and home redesign         | 1          | `ScreenshotFrame`, `RackCard`, `StatusLed`, `Callout`, `Kbd` in `packages/ui`; landing components from §6.1–6.2; `SignalRack`; `faq` collection; `stats.ts`, `platforms.ts`; delete §5 files.                                                                  | No `ox-*` classes or `style.css`; no hardcoded counts; Lighthouse budgets met on `/`.               |
| 3   | Feature pages                           | 2          | `Feature` layout, 11 pages, `/features` index, effects `ParamTable`, screenshot shot list, OG image generation.                                                                                                                                                | Every view and major feature has a linked page with its own OG image.                               |
| 4   | Docs foundation                         | 2          | Starlight + all overrides, token mapping, Pagefind, Getting started, Audio setup, Your data, Help.                                                                                                                                                             | A new player reaches first sound on each platform using only the docs; search works offline.        |
| 5   | User guide                              | 4, #670    | Remaining §7.1 sections; `tours.json` + tour→page test.                                                                                                                                                                                                        | Every tour id maps to a page; test enforces it.                                                     |
| 6   | Developer guide                         | 4          | `sync-landing-docs.mjs` (+ `--check`, AGENTS.md entry), synced pages, new dev pages, generated licenses page.                                                                                                                                                  | A contributor can build every target and land a change using only `/docs/dev`.                      |
| 7   | Blog and changelog                      | 2          | Blog collection, index/post/tags/RSS, `LatestPosts`, `/changelog`, 2 launch posts.                                                                                                                                                                             | A new `.md` file publishes a post with RSS, sitemap, OG image.                                      |
| 8   | SEO, analytics, quality gates           | 3, 5, 7    | JSON-LD set, Search Console/Bing, CF Web Analytics + `/privacy`, `/404`, link check, Lighthouse CI enforcing, Playwright smoke, axe.                                                                                                                           | All gates enforced in CI; all pages in the sitemap and indexed.                                     |
| 9   | App ↔ docs links                        | 5, #670    | `docsUrl` per tour in `tourCatalog.ts` ("Read the full guide"), Help menu link, `?view=` deep links in `apps/web`.                                                                                                                                             | Every tour ends with a working link to its guide; feature pages open the right view.                |

Phases 3, 4 and 7 can run in parallel after phase 2; 5 and 6 in parallel after 4.

## 12. Risks

- **Starlight re-skin depth**: overriding many components can break on Starlight
  upgrades. Mitigation: pin the minor, keep overrides thin wrappers around
  `@openaxe/ui`, a visual check of one docs page in CI.
- **CF git build vs repo files**: solved by committed generated files + `--check`.
- **Hero performance**: the Cymatics island is WebGPU; it must load after LCP
  (`client:visible` or `client:idle`), fall back to the static logo, and never
  block the screenshot from painting.
- **Content volume**: the user guide is the largest piece of work; phase 4
  ships the pages that matter most first.
