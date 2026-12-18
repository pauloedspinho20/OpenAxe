# @openaxe/landing

The OpenAxe site at <https://openaxe-site.pages.dev>: home, downloads and (from
later phases of [#671](https://github.com/pauloedspinho20/OpenAxe/issues/671))
docs and blog. It's [Astro](https://astro.build) with static output, styled
with `@openaxe/ui` tokens and components. The plan is
[docs/plans/landing-overhaul.md](../../docs/plans/landing-overhaul.md).

## Commands

Run from the repo root (or drop `--filter` inside this folder). Astro needs
Node ≥ 22.23.4; `.node-version` pins 24.

| Command                                         | What it does                                                                            |
| ----------------------------------------------- | --------------------------------------------------------------------------------------- |
| `pnpm --filter @openaxe/landing dev`            | Dev server.                                                                             |
| `pnpm --filter @openaxe/landing build`          | `prebuild` refreshes the release data, then `typecheck`, then `astro build` to `dist/`. |
| `pnpm --filter @openaxe/landing typecheck`      | `astro sync` + `tsc` (no `astro check`: it doesn't support TypeScript 7).               |
| `pnpm --filter @openaxe/landing preview`        | Serves `dist/`.                                                                         |
| `pnpm --filter @openaxe/landing fetch:releases` | Refreshes `src/generated/releases.json` (falls back to the snapshot offline).           |

A build rewrites `src/generated/releases*.json` from GitHub. Don't commit
those changes unless you mean to update the snapshot.

## Layout

- `src/pages/`: one file per route. `releases-data.json.ts` and `robots.txt.ts`
  are generated files, not pages.
- `src/layouts/Base.astro`: the shell every page uses (theme bootstrap, SEO,
  header, footer, site script).
- `src/components/`: `Seo`, `SiteHeader`, `SiteFooter`, plus the React
  `SignalArchitecture` rack.
- `src/data/site.ts`: URLs, version and nav. The site's own address lives only
  in `astro.config.mjs` (`site`).
- `src/*.ts`: the site script (`main.ts`): theme, nav collapse, tabs, the
  download picker and the licenses list.
- `public/`: copied as is, including `_redirects`.

React runs only in islands (`client:only`): the hero knob
(`src/heroVisual/HeroVisual.tsx`) and the rack. Everything else is static HTML.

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
