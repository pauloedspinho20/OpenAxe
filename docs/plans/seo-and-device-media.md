# PRD: Search and sharing refresh, with device mockups

Status: proposal, tracked in [#769](https://github.com/pauloedspinho20/OpenAxe/issues/769). All five phases (#770 to #774) are built, with the answers recommended in section 10 for Q1 to Q4. Still open: the check on a real iPhone and iPad (R9), the previews in the five chat apps, uploading `/og/github.png` in the repository settings, and the plugin picture (P1), which needs a capture of the native plugin. Section 1 describes the sites before it. Written 2026-12-23 against v0.24.0. Part of the landing epic
[#671](https://github.com/pauloedspinho20/OpenAxe/issues/671); splits work with
[#679](https://github.com/pauloedspinho20/OpenAxe/issues/679) (see [section 4](#4-non-goals)).

New search metadata and sharing images for the app and the landing page, based on the current design and
features, plus a reusable set of iPhone, iPad and Mac mockups for the landing page and docs.

**How to read this.** **[asked]** came from the maintainer. **[proposed]** is this document's recommendation;
the ones that need an answer are in [Open questions](#10-open-questions). **[measured]** was checked on
2026-12-23 on the live sites or in the code.

## 1. Problem

People meet OpenAxe through a link in a chat, a post or a search result. Today that link often shows nothing,
or the same picture as every other page, and none of the pictures show that OpenAxe also works on a phone or a
tablet.

There is no user research or traffic data behind this. The evidence is the audit below.

### What is wrong today [measured]

| #   | Finding                                                                                                                                                                                     | Effect                                                                     |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| F1  | The app (`openaxe.pages.dev`) has a title, "OpenAxe", and nothing else: no description, canonical, Open Graph or Twitter tags                                                               | A shared app link has no picture or text                                   |
| F2  | The app's `/robots.txt`, `/sitemap.xml` and `/og-image.png` return the app's HTML with status 200                                                                                           | Crawlers read HTML where they expect a robots file                         |
| F3  | All 63 docs pages declare a canonical and `og:url` ending in `.html`. That address redirects (308) to the one without it, which is the one in the sitemap                                   | Search engines get two conflicting addresses for 63 of the site's 90 pages |
| F4  | 76 of 90 landing pages share one image: all 63 docs pages and 13 others, including Download                                                                                                 | A link to the reverb docs looks the same as a link to the home page        |
| F5  | Docs pages have no image description (`og:image:alt`)                                                                                                                                       | Nothing for screen readers in link previews                                |
| F6  | `og-image.png` was retaken on 2026-12-22 and is already out of date: it says v0.23.0 and shows the old scene bar                                                                            | The main image goes stale with every release                               |
| F7  | There are two card designs from two generators: `buildOgImage` in `capture-screenshots.mjs` (Playwright, whatever fonts the machine has) and `renderOgImage` in `lib/og.ts` (at build time) | The home card and the feature cards do not look like one product           |
| F8  | Feature cards cut the description mid-sentence. The Rig card ends "in series or in parallel, and hear"                                                                                      | Looks broken                                                               |
| F9  | The GitHub repository's social image is a 512×512 icon with the old red logo                                                                                                                | Every shared GitHub link shows retired branding                            |
| F10 | The home hero says "20+ effects". The home description says 12, which is what `STATS.effects` counts                                                                                        | The page contradicts itself and its own rule in `stats.ts`                 |
| F11 | `docs/marketing-copy.md` still describes v0.7.0, including LEARN, a view that no longer exists                                                                                              | New copy written from it would be wrong                                    |
| F12 | The home description is 200 characters, and two titles are over 65 (home 70, Control 68)                                                                                                    | Likely to be cut in search results                                         |
| F13 | Every app screenshot is taken at 1440×900. `desktop.md` and `plugin.md` have no picture at all (`media:audit`)                                                                              | The phone and tablet layouts are described in the docs but never shown     |

### What already works

- `Seo.astro` gives every non-docs page a full set of tags from one `site` value.
- `lib/og.ts` already draws cards at build time, with a bundled font, for features and blog posts.
- `mediaManifest.json`, `capture-screenshots.mjs` and the `landing-screenshots.yml` workflow already retake
  screenshots and open a PR.

This work extends those three. It does not add a second pipeline.

### Can the app fill a phone or tablet screen? [measured]

All six views were opened in Chromium's touch emulation at iPhone and iPad sizes. None scrolled sideways.

| Screen                  | Result                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------ |
| iPhone portrait 402×874 | Good. Bottom tab bar, vertical grid. RIG, TABS, THEORY and VISUALS are the strongest                               |
| iPad landscape 1210×834 | Good. Full desktop layout. TABS, RIG and VISUALS are the strongest                                                 |
| iPad portrait 834×1210  | Good. TABS fills the page; CAPTURE leaves half the screen empty                                                    |
| iPhone landscape        | **Do not use.** The bars take most of the height and the grid is out of view                                       |
| PLAYER, any size        | Opens on a YouTube video with someone's face and artwork. **Use the vinyl deck** with the demo track, as we do now |

This was emulation, not Safari on a real device. See R9.

## 2. Users

- **A guitarist who gets a link** in Discord, WhatsApp, Reddit or X, and decides in a second whether to open it.
- **A player searching** for something specific, such as "free NAM plugin" or how to set up a noise gate.
- **A visitor on a phone or tablet** who wants to know whether it works there before trying.
- **A writer or creator** who needs good pictures from the press page.
- **The maintainer**, who should not redo images by hand at each release.

## 3. Goals

1. Every link to the app, the landing page or the repository shows a current, on-brand picture and text.
2. Every indexable page has one address, and all its tags agree on it.
3. Each docs, feature and blog page has a card that names that page.
4. The landing page and docs show OpenAxe on a Mac, an iPad and an iPhone, without suggesting a mobile app
   that does not exist.
5. One command retakes every image. A release never makes a card wrong.

## 4. Non-goals

| Not doing                                                                                                              | Why                                                                       |
| ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Structured data for docs, sitemap `lastmod`, Search Console, analytics, `/privacy`, `/404`, Lighthouse and link checks | Already in #679. This PRD only takes the tags, the images and their tests |
| Opening an app view from a link (`?view=`), and a card per app view                                                    | Belongs to #680. The app stays one page with one card                     |
| A new domain                                                                                                           | The epic decided to stay on `openaxe-site.pages.dev`                      |
| App Store and Play Store screenshots                                                                                   | There is no store app. The capture sizes chosen here can be reused later  |
| Light-theme images, translated images                                                                                  | The epic decided on dark screenshots and English only                     |
| 3D or animated device scenes, video inside a device                                                                    | Costly to keep current. #298 covers video                                 |
| A redesign of the landing page                                                                                         | Mockups go into sections that exist                                       |

## 5. User stories

1. As a guitarist, I want a shared OpenAxe link to show what it is, so that I can decide to open it.
2. As a player, I want a docs link to say which page it is, so that I know it answers my question.
3. As a phone or tablet owner, I want to see OpenAxe on my kind of device and how to open it there, so that I
   do not look for an app that does not exist.
4. As a docs reader on a phone, I want pictures of the layout I have, so that I can find the controls.
5. As a writer, I want device pictures I can download, so that I do not have to make my own.
6. As the maintainer, I want one command to retake everything, so that a UI change does not mean a day of
   image editing.

## 6. Must have (P0)

### R1. The app has its own tags [asked]

Add a title, description, canonical, Open Graph and Twitter tags to `apps/web/index.html`, and a real
`robots.txt` to `apps/web/public`.

- The page is static HTML, so the tags must be in the file. Crawlers for link previews do not run the app.
- **The image is served by the landing page**, at `https://openaxe-site.pages.dev/og/app.png` [proposed].
  Everything in `apps/web/public` also ships inside the desktop app and plugin, which have no use for it.
- The desktop app and plugin load the same HTML. The new tags do nothing there.

Done when:

- [ ] The built `index.html` has every tag, with absolute `https` addresses.
- [ ] `/robots.txt` on the app returns `text/plain`.
- [ ] The app link shows the right title, text and picture in the apps listed in [section 9](#9-how-we-will-know).
- [ ] The desktop app and plugin still open, and their window title is unchanged.

### R2. Docs pages agree on one address

`src/starlight/routeData.ts` already removes `.html` from the sidebar links. Do the same to the canonical and
`og:url`.

Done when:

- [ ] No page has `.html` in its canonical or `og:url`.
- [ ] For every page, canonical, `og:url` and the sitemap entry are the same, and the address returns 200
      without a redirect.

### R3. One card design, drawn at build time [asked]

`lib/og.ts` draws every card, including the home page and the app. `buildOgImage` is removed from
`capture-screenshots.mjs`. `/og-image.png` keeps its address, because existing posts point at it.

| Card            | Picture                                | Title                                       |
| --------------- | -------------------------------------- | ------------------------------------------- |
| Home            | Mac, iPad and iPhone together          | "Free your chains", the site's own headline |
| App             | Mac with RIG, iPhone with RIG          | "Play in your browser"                      |
| Download        | Mac with RIG                           | "Desktop app and plugin"                    |
| Feature (10)    | That view on the device that suits it  | The page's title                            |
| Docs (63)       | The page's first screenshot, else none | The page's title, under its section name    |
| Blog post       | Its cover                              | The post's title                            |
| Everything else | None                                   | The page's title                            |

Rules for every card:

- 1200×630 PNG, at most 300 KB. The largest of the seven sampled today is 230 KB.
- Real wordmark from `brand/`, not letters set in a similar font.
- The title is readable when the card is 400 px wide. No text below 22 px.
- **No version number, "beta", latency or sample-rate claims.** Counts come from `STATS`.
- Text is never cut mid-sentence. If the description does not fit, use a shorter one written for the card, or
  none.
- Nothing important within 40 px of the edges. The device may run off the right edge.

Done when:

- [ ] Every indexable page has its own card, except tag and paginated pages, which use the Blog card.
- [ ] Every page has `og:image`, its width, height and alt, and `twitter:image`.
- [ ] Two builds on different machines give the same cards.
- [ ] A missing screenshot fails the build with the page's name.
- [ ] Landing build time is measured before and after. If cards add more than 60 seconds, cache them.

### R4. Card addresses change when the card changes

Chat apps and social sites keep a copy of an image by its address. Add a short hash of the content to the
address in the tag (`/og/features/rig.png?v=3f9a1c`). The path without it keeps working.

Done when:

- [ ] Changing a title changes only that page's image address.

### R5. Titles and descriptions match the product [asked]

Rewrite them for the current app: six views, channels, presets with eight scenes, looper, synth and capture.

| Page | Proposed title                                | Proposed description                                                                                                                                     |
| ---- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home | OpenAxe: Free Guitar & Bass Rig with NAM Amps | Free, open-source guitar and bass rig. Neural Amp Modeler amps, cab IRs, effects, a synth and a looper, in your browser, on your desktop or in your DAW. |
| App  | OpenAxe: Play Guitar & Bass in Your Browser   | Plug in and play through Neural Amp Modeler amps, cabs and effects in your browser. Free and open source, with no account and nothing to install.        |

- Titles up to 60 characters and descriptions up to 160, checked by a test. These are our limits; search
  engines cut by width and do not publish a fixed number.
- Fix the "20+ effects" line in `Hero.astro` so it reads from `STATS`.
- Rewrite `docs/marketing-copy.md` from the current README and changelog, or delete it (Q5).

Done when:

- [ ] Titles and descriptions are unique and within the limits on every page.
- [ ] No effect or block count is typed by hand on the site.

### R6. Device screenshots come from the capture script [asked]

Add device sizes to `capture-screenshots.mjs`, and an optional `device` field to the manifest.

| Device          | Page size | Scale | Used for                                    |
| --------------- | --------- | ----- | ------------------------------------------- |
| Mac             | 1440×900  | 2     | Existing screenshots, reused where possible |
| iPad landscape  | 1210×834  | 2     | RIG, TABS, VISUALS                          |
| iPad portrait   | 834×1210  | 2     | TABS                                        |
| iPhone portrait | 402×874   | 3     | RIG, THEORY, TABS, VISUALS                  |

Each one uses touch emulation and the demo content the script already sets up: Tone Shaper with models loaded,
the demo song and the demo backing track. The capture hides the header's version number.

The sizes above are the whole screen. Emulation does not reserve room for the status bar, camera cutout or home
indicator: in the test shots the app's header starts at the very top, where the cutout would cover it. So capture
at the height left after those areas, and let the frame draw them in the app's background colour. Check the
exact heights on the devices used for R9.

Done when:

- [ ] `--group=devices` retakes only these, and `--dry-run` lists them.
- [ ] No picture contains a YouTube thumbnail, a face, a personal device name, or an empty rig.
- [ ] No control sits under the camera cutout or the home indicator.
- [ ] `landing-screenshots.yml` includes the new files in its PR.

### R7. Mockups are built by a script, from our own frames [asked]

A script places a screenshot in a device frame and writes a transparent WebP.

- **We draw the frames** as SVG [proposed]: simple dark shapes with the right proportions, no Apple logo and no
  copied product photo. They match the hardware look of the site, and avoid Apple's rules for its own artwork
  (Q2).
- **The result is a normal image file, not a component** [proposed]. Most docs are plain Markdown, and the same
  file works in docs, cards, blog posts and the press page.
- A mockup is made from a screenshot already in the manifest, so a retake updates both.
- `ScreenshotFrame` stays for full-width screenshots. A mockup is never put inside it.

The first set:

| Mockup                 | Shows                                         |
| ---------------------- | --------------------------------------------- |
| `device-trio`          | Mac with RIG, iPad with TABS, iPhone with RIG |
| `device-mac-rig`       | Mac with RIG                                  |
| `device-ipad-tabs`     | iPad with TABS                                |
| `device-ipad-visuals`  | iPad with VISUALS                             |
| `device-iphone-rig`    | iPhone with RIG                               |
| `device-iphone-theory` | iPhone with THEORY                            |

Done when:

- [ ] One command rebuilds the set, and running it twice changes nothing.
- [ ] Edges look clean on the dark and light themes.
- [ ] Each mockup is at most 250 KB at its largest size. Pages serve AVIF or WebP in several widths.
- [ ] Each has alt text that says the device and what is on screen.

### R8. Mockups appear where they help [asked]

| Place                                                     | Mockup              | Note                                                                |
| --------------------------------------------------------- | ------------------- | ------------------------------------------------------------------- |
| Home hero                                                 | `device-trio`       | Replaces the flat screenshot. The playable rig is further down (Q1) |
| Home, platform section                                    | `device-iphone-rig` | Beside "Web app", with "Works on phones and tablets in the browser" |
| `/download`                                               | `device-mac-rig`    |                                                                     |
| `/features/tabs`, `/features/visuals`, `/features/theory` | The matching one    | Added in the page body. The full screenshot stays at the top        |
| Docs: Play in the browser                                 | `device-iphone-rig` | In a new "On a phone or tablet" section                             |
| Docs: Install the desktop app                             | `device-mac-rig`    | Has no picture today                                                |
| Docs: The rig                                             | `device-iphone-rig` | Beside the sentence on the vertical grid                            |
| Docs: Tabs, Theory                                        | The matching one    |                                                                     |
| `/press`                                                  | All                 | As downloads, with the existing screenshots                         |

Everywhere else keeps the plain or cropped screenshot. A device frame makes the interface smaller, so it is
wrong for docs that explain a control.

**iPhone and iPad pictures must say "in the browser"** in the caption or the text beside them. The site lists
iOS and Android as planned, and that does not change.

Done when:

- [ ] No page suggests an iPhone or iPad app can be downloaded.
- [ ] The home page's largest paint is still the headline, and layout shift stays under 0.05.
- [ ] At 375 px wide, the hero shows one device, not three tiny ones.
- [ ] `media:audit` reports nothing missing and `mediaManifest.test.ts` passes.

### R9. The web app is checked on a real iPhone and iPad

The pictures are a promise. Before they are published, open the live app in Safari on both, power on, play
through an input, and open each view shown.

Done when:

- [ ] Sound works on both, and the result is written in the PR.
- [ ] Each view matches its picture. If one does not, that mockup is dropped or the bug is fixed first.

### R10. Tests keep it this way

- [ ] A test reads the built site and fails on: a missing or duplicate title, description or canonical; an
      address with `.html`; a missing image or alt; a card that is not 1200×630 or is over 300 KB.
- [ ] A test reads the app's built `index.html` for the R1 tags.
- [ ] Both run in `ci.yml`.

## 7. Nice to have (P1)

- **GitHub social image.** The build also writes a 1280×640 version of the home card. The maintainer uploads it
  in the repository settings, because GitHub has no API for it. Replaces the old red logo (F9).
- **Install screenshots.** Add iPhone and desktop screenshots to the app's `manifest.webmanifest`, which
  browsers can show when installing it. Point them at files that do not ship in the desktop app and plugin.
- **Plugin picture.** A real capture of the plugin window for `plugin.md`, which has no picture. It must come
  from the plugin itself: it has no THEORY, TABS or PLAYER, so a web screenshot would be wrong.
- **Square and tall images** (1080×1080 and 1080×1920) of the home and feature cards, for social posts.
- **Preview page.** A development-only page that shows every card at 400 px wide, for review.

## 8. Later (P2)

- A card per app view, once `?view=` exists (#680).
- Android phone and Windows laptop frames. The frame script should take any frame and screen position.
- Store screenshots, when a store app exists.

## 9. How we will know

There is no traffic data yet, so the targets that matter at launch are ones we can check directly.

| Measure                              | Today       | Target                             | How                                       |
| ------------------------------------ | ----------- | ---------------------------------- | ----------------------------------------- |
| Pages whose canonical redirects      | 63 of 90    | 0                                  | R10 test                                  |
| Pages using the shared default image | 76 of 90    | 0                                  | R10 test                                  |
| Preview tags on the app              | None        | Complete                           | R10 test                                  |
| Link previews that look right        | Not checked | All 5 links in all 5 apps          | By hand, once per release of a new design |
| Docs pages with no picture           | 2           | 1, or 0 with the P1 plugin picture | `media:audit`                             |

The 5 links are home, app, one feature, one docs page and one blog post. The 5 apps are Discord, WhatsApp,
iMessage, X and Slack.

**After launch, once #679 adds Search Console:** record indexed pages and clicks in the first week, then
compare after 4 and 12 weeks. Expect all 63 docs pages indexed under their address without `.html`. No click
target is set, because there is no baseline to base one on.

## 10. Open questions

| #   | Question                                                      | Recommendation                                                                                                                      | Who                                         | Blocks  |
| --- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- | ------- |
| Q1  | Should the three-device picture replace the hero screenshot?  | Yes. It says "runs everywhere" at a glance, and the full interface is shown lower down. This changes an epic decision               | Maintainer                                  | Phase 4 |
| Q2  | Our own frames, or Apple's official ones?                     | Our own. Apple's artwork comes with usage terms that were **not reviewed** for this PRD. If you prefer them, read those terms first | Maintainer                                  | Phase 3 |
| Q3  | Should the app appear in search results, or only the landing? | Yes, let it appear. People search for the name and want to open it. The two titles are written to be different                      | Maintainer                                  | Phase 1 |
| Q4  | Is "Free your chains" the right headline for the home card?   | Yes, with "Free guitar and bass rig" under it, since the headline alone does not say what OpenAxe is                                | Maintainer                                  | Phase 2 |
| Q5  | Rewrite or delete `docs/marketing-copy.md`?                   | Delete it. The press page has current text built from `STATS`                                                                       | Maintainer                                  | Nothing |
| Q6  | Does the app work with sound in Safari on an iPhone and iPad? | Test it (R9)                                                                                                                        | Maintainer or engineering, with the devices | Phase 4 |

## 11. Risks

| Risk                                                         | Response                                                                 |
| ------------------------------------------------------------ | ------------------------------------------------------------------------ |
| iPhone pictures make people look for an app                  | "In the browser" beside each one, and "planned" stays on iOS and Android |
| The app does not work well on a real phone                   | R9 comes before publishing. Mac and iPad pictures can ship alone         |
| About 85 cards slow the build, which also runs on Cloudflare | Measured in R3, with caching if needed                                   |
| `astro.config.mjs` and `Seo.astro` are also edited by #679   | Phases 1 and 2 land first, or #679 rebases on them                       |
| The app's screens change while this is built                 | Retake everything once, at the end of phase 4                            |
| Old previews stay in chat apps after launch                  | R4 for new shares. Messages already sent keep the old picture            |

## 12. Phases

One PR each into `dev`. No deadline has been set. Phase 1 fixes real faults and needs no design, so it should
not wait for the rest.

| Phase                | Contents                                                                           | Done when                              | Depends on      |
| -------------------- | ---------------------------------------------------------------------------------- | -------------------------------------- | --------------- |
| 1. Fix the tags      | R1 with the current image, R2, R5, and the tag tests in R10                        | Tests pass; the app link has a preview | Q3              |
| 2. One card design   | R3 and R4 with existing screenshots, image tests in R10                            | Every page has its own card            | Phase 1, Q4     |
| 3. Devices           | R6 and R7: device screenshots, frames, the mockup script                           | One command builds the set             | Q2              |
| 4. Place and publish | R8, R9, device pictures in the home, app, download and feature cards, final retake | Previews checked by hand in the 5 apps | Phases 2, 3, Q1 |
| 5. Extras            | P1 items worth doing                                                               |                                        | Phase 4         |

Phases 2 and 3 can run at the same time.

**Launch checklist:** the media section of `AGENTS.md` and its synced copy in the developer guide,
`apps/landing/README.md`, the comment about `og-image.png` in `gen-brand-icons.mjs`, the paths in
`landing-screenshots.yml`, and the GitHub social image.
