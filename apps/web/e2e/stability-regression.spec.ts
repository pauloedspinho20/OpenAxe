import { test, expect, type Page } from '@playwright/test'

/**
 * A practical stand-in for issue #11's "audio engine regression tests:
 * glitch-free model switching, CPU load under dual-chain + full FX". Real
 * audio-glitch waveform analysis and CPU-load measurement aren't feasible
 * from Playwright (no fixture .nam/IR files ship in this repo, and there's
 * no way to record/inspect the actual audio graph's output samples from
 * here) - what this *can* verify, and does, is that building a full 10-
 * block chain, toggling every bypass, and tearing blocks back down again
 * doesn't throw, doesn't leave the UI stuck, and doesn't leave a single
 * console error behind. True glitch/CPU regression testing needs either a
 * dedicated OfflineAudioContext-based Vitest suite or manual QA with real
 * model files - both are still open (see the issue).
 */
/**
 * Open the Add-a-block menu for an empty grid cell.
 *
 * This test exercises engine churn, not pointer hit-testing, so it activates
 * the cell's button directly rather than via a coordinate click. On the mobile
 * (transposed) layout a pointer click is unreliable here: Playwright re-scrolls
 * the cell on every retry, and each time something else covers it - the sticky
 * header/inspector panel, or the output jack and cable of the block above it.
 * Tap/click placement itself is covered by core-flow and send-return.
 */
async function clickAddCell(page: Page, row: number, col: number) {
  const cell = page.getByRole('button', {
    name: `Add a block at row ${row}, column ${col}`,
    exact: true,
  })
  await expect(cell).toBeVisible()
  await cell.evaluate((el) => (el as HTMLButtonElement).click())
}

async function removeBlock(page: Page, kind: string, isMobile: boolean) {
  if (!isMobile) {
    await page.getByRole('button', { name: `Actions for ${kind}` }).click()
    await page.getByRole('button', { name: 'Remove block' }).click()
    return
  }
  const card = page.getByRole('button', {
    name: `${kind} block - click or Enter to edit, arrow keys to move`,
    exact: true,
  })
  await card.evaluate((el) =>
    el.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 100,
      }),
    ),
  )
  await page.getByRole('menuitem', { name: 'Remove block', exact: true }).click()
}

async function toggleBlockBypass(
  page: Page,
  kind: string,
  action: 'Bypass' | 'Enable',
  isMobile: boolean,
) {
  if (!isMobile) {
    await page.getByRole('button', { name: `${action} ${kind}`, exact: true }).click()
    return
  }
  const card = page.getByRole('button', {
    name: `${kind} block - click or Enter to edit, arrow keys to move`,
    exact: true,
  })
  await card.evaluate((el) =>
    el.dispatchEvent(
      new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 100,
        clientY: 100,
      }),
    ),
  )
  await page.getByRole('menuitem', { name: `${action} block`, exact: true }).click()
}

test('builds a full FX chain, toggles every bypass, and tears it down without errors', async ({
  page,
  context,
}, testInfo) => {
  const isMobile = testInfo.project.name === 'chromium-mobile'
  // Heaviest test in the suite: it sequentially builds 10 WASM-backed effect
  // blocks, each of which compiles/instantiates an AudioWorklet + fetches the
  // core .wasm. Under the parallel 4-worker matrix that routinely exceeds the
  // 30s default on a loaded machine (the grid reflows as blocks land, so a
  // "+" button can move mid-click), so give it a real budget. It passes in
  // ~6s in isolation; this is headroom, not a per-test norm.
  test.setTimeout(180_000)
  // Scene applies are async end to end and only *start* once the engine is
  // ready: useSceneEngine fires reloadActive when status becomes 'ready'
  // (== the "Power off" button flips visible), then applyPreset reads the
  // preset from IndexedDB, tears down + rebuilds the worklet, and loadGraph
  // renders the blocks. The initial 3-block wait and the slot-8 switch below
  // race that apply, so give them the same generous budget this heavy test
  // already runs under.
  const SCENE_LOAD_TIMEOUT = 90_000
  const pageErrors: string[] = []
  const consoleErrors: string[] = []
  page.on('pageerror', (err) => pageErrors.push(err.message))
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text())
  })

  // Hermetic update check (see src/hooks/useUpdateCheck.ts): the hook fetches
  // the landing's release manifest on every fresh load. Fulfill it with a tag
  // older than the app version so the hook resolves to "no update" (browsers
  // log failed/real network fetches as console errors no matter how carefully
  // the hook catches them, which would trip the zero-console-error assertion
  // below).
  await page.route('**/releases-data.json', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        releases: [
          {
            tag_name: 'v0.0.0',
            html_url: 'https://openaxe-site.pages.dev/releases.html',
            published_at: null,
          },
        ],
      }),
    }),
  )

  // Start from a clean slate. Each test runs in a fresh browser context, so
  // IndexedDB is already empty; clear localStorage BEFORE the app script runs
  // so the first-run dialog never appears and the offline FX seeding takes the
  // "setup already done" path on first load.
  //
  // The previous approach (goto '/', then clear + delete IndexedDB, then
  // reload) was racy: the first goto boots the app, which opens an IndexedDB
  // connection, so deleteDatabase() fired onblocked and resolved WITHOUT
  // deleting. The reloaded page then saw the first boot's *partial* seeding as
  // an established session and never re-seeded the factory scene - the grid
  // came up empty ("Clean" missing, every slot "Empty") and this test's
  // 3-block wait failed intermittently on mobile under parallel load.
  await context.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
  })
  await page.goto('/')
  const onboardingClose = page.getByRole('button', { name: "Let's go" })
  if (await onboardingClose.isVisible().catch(() => false)) {
    await onboardingClose.click()
  }

  await page.getByRole('button', { name: 'Power on' }).click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })

  // Scene slot 1 ("Clean") is the factory default and loads a Compressor +
  // EQ (+ auto Mixer) into row 1, columns 1-3, on every fresh session (see
  // factoryScenes.ts). This test wants a genuinely empty grid to build its
  // own full chain on (and needs the Compressor/EQ kinds free of name
  // collisions for the bypass/enable/remove steps below), so it switches to
  // slot 8 ("Bypass") - the factory scene with an empty chain. Even an
  // "empty" chain still gets a merge Mixer (see buildFactoryPreset), so that
  // one block is removed before the grid is truly empty.
  //
  // Wait for the switch to actually land before removing anything. Slot
  // switching is async end to end - sceneNavigator.applySlot awaits the
  // IndexedDB preset read and then applyPreset's worklet teardown/rebuild,
  // and the grid only re-renders on that final loadGraph. Clicking straight
  // through leaves a window where the DOM still shows Clean's three blocks,
  // so "Remove Mixer" removes *Clean's* Mixer and scene 8's own Mixer then
  // arrives into a grid this test believes it just emptied - which is how
  // this flaked on CI (run 33339848912: count went 2, then 1, never 0).
  // Counts are unambiguous here because applyPreset calls loadGraph exactly
  // once, after the rebuild: 3 is Clean, 1 is scene 8, there is no
  // intermediate state to race against.
  const blocks = page.getByRole('button', { name: /block - click or Enter to edit/ })
  await expect(blocks).toHaveCount(3, { timeout: SCENE_LOAD_TIMEOUT })
  await page.getByRole('button', { name: /^(8|Slot 8\b)/ }).click()
  // The SceneBar now guards preset switches behind an "Unsaved changes" dialog
  // when the loaded preset reads as dirty; this test doesn't care about the edits.
  const discard = page.getByRole('button', { name: 'DISCARD' })
  if (await discard.isVisible({ timeout: 2000 }).catch(() => false)) await discard.click()
  await expect(blocks).toHaveCount(1, { timeout: SCENE_LOAD_TIMEOUT })
  // Mixer removal lives in the block's actions sheet (⋯ menu) on desktop and
  // in the card's context menu on <=640px mobile where card buttons collapse.
  await removeBlock(page, 'Mixer', isMobile)
  await expect(blocks).toHaveCount(0)

  // All 10 compiled effect kinds (effects.config.json #313): the four
  // DSPark-backed ones (issue #22's last migration - Gate, Compressor, EQ,
  // Tremolo) plus six that already run on packages/core. Filter/ring-mod/
  // granular-delay/pitch-shifter are compiled out, so they must not appear
  // here - the palette (PALETTE_BLOCK_KINDS) won't offer them and the
  // menuitem lookup would time out.
  const FX_KINDS = [
    'Gate',
    'Comp',
    'EQ',
    'Tremolo',
    'Reverb',
    'Chorus',
    'Flanger',
    'Phaser',
    'Delay',
    'Rotary',
  ]

  // One block per column across the grid's 3 rows - well within GRID_ROWS x
  // GRID_COLS, and spread across rows so the semi-auto wiring (see
  // graphStore.ts) has to splice/anchor a mix of adjacent and orphaned cells.
  for (let i = 0; i < FX_KINDS.length; i++) {
    const row = (i % 3) + 1
    const col = Math.floor(i / 3) + 1
    await clickAddCell(page, row, col)
    await page.getByRole('menuitem', { name: FX_KINDS[i], exact: true }).click()
  }
  await clickAddCell(page, 1, 5)
  await page.getByRole('menuitem', { name: 'Mixer', exact: true }).click()

  for (const kind of FX_KINDS) {
    await toggleBlockBypass(page, kind, 'Bypass', isMobile)
  }
  for (const kind of FX_KINDS) {
    await toggleBlockBypass(page, kind, 'Enable', isMobile)
  }

  for (const kind of [...FX_KINDS, 'Mixer']) {
    await removeBlock(page, kind, isMobile)
  }

  await expect(page.getByRole('button', { name: /block - click or Enter to edit/ })).toHaveCount(0)
  // The engine itself should have stayed up throughout - not just the grid emptying out.
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible()

  expect(pageErrors, `Uncaught page errors: ${pageErrors.join('\n')}`).toEqual([])
  expect(consoleErrors, `Console errors: ${consoleErrors.join('\n')}`).toEqual([])
})
