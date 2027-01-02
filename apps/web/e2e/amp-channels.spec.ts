import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test, expect, type Locator, type Page } from '@playwright/test'

/** A preset whose amp has four channels (issue #730). */
const model = (name: string) =>
  readFileSync(
    fileURLToPath(
      new URL(
        `../../../packages/core/third_party/nam-core/example_models/${name}.nam`,
        import.meta.url,
      ),
    ),
    'utf8',
  )

const PRESET = {
  id: 'four-channels',
  name: 'Four Channels',
  tags: [],
  favorite: false,
  createdAt: 1,
  updatedAt: 1,
  masterLevel: 1,
  masterMuted: false,
  hasChannels: true,
  activeScene: 0,
  scenes: Array.from({ length: 8 }, (_, i) => ({
    name: ['Clean', 'Lead'][i] ?? '',
    level: 1,
    blocks: { a: { params: {}, bypass: false, channel: i === 1 ? 1 : 0 } },
  })),
  blocks: [
    {
      id: 'a',
      kind: 'amp',
      row: 0,
      col: 0,
      params: {},
      channel: 0,
      channels: [
        { params: { input_level: 0.5 }, modelId: 'm-clean', modelName: 'Clean Amp' },
        { params: { input_level: 0.75 }, modelId: 'm-lead', modelName: 'Lead Amp' },
        { params: { input_level: 1 }, modelId: 'm-clean', modelName: 'Clean Amp' },
        { params: { input_level: 1.25 }, modelId: 'm-gone', modelName: 'Gone Amp' },
      ],
    },
  ],
  edges: [
    { id: 'e1', from: { blockId: 'IN', port: 0 }, to: { blockId: 'a', port: 0 } },
    { id: 'e2', from: { blockId: 'a', port: 0 }, to: { blockId: 'OUT', port: 0 } },
  ],
}

/** SAVE is off, or on a phone, hidden. */
async function expectNothingToSave(page: Page) {
  const save = page.getByRole('button', { name: 'SAVE', exact: true, disabled: false })
  await expect(save).toHaveCount(0)
}

async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
}

/** Keep the rig and the store the app uses, to see which models are in and to change channel. */
async function watchRig(page: Page) {
  await page.evaluate(async () => {
    const { GraphRig } = await import('/src/engine/GraphRig.ts')
    ;(window as any).store = (await import('/src/state/graphStore.ts')).useGraphStore
    const create = GraphRig.create.bind(GraphRig)
    GraphRig.create = async (...args: Parameters<typeof create>) =>
      ((window as any).rig = await create(...args))
  })
}

const assets = (page: Page) =>
  page.evaluate(() => {
    const block = (window as any).rig.getBlock('a')
    return [0, 1, 2, 3].map((i) => {
      const asset = block?.assets.get(i)
      return asset ? `${asset.name}: ${asset.state}` : null
    })
  })

const shown = (page: Page) =>
  page.evaluate(() => {
    const block = (window as any).store.getState().blocks[0]
    return [block.channel, block.params.input_level]
  })

const LOADED = ['Clean Amp: loaded', 'Lead Amp: loaded', 'Clean Amp: loaded', 'Gone Amp: missing']

const scenes = (page: Page) => page.getByRole('group', { name: 'Preset scenes' })

/** Power on with the preset open. Returns what went wrong, filled in as it happens. */
async function openPreset(page: Page): Promise<string[]> {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })
  page.on('pageerror', (e) => problems.push(e.message))
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
  await page.goto('/')
  await page.evaluate(
    async (models) => {
      const { putCachedAsset } = await import('/src/engine/assetCache.ts')
      for (const [id, text] of Object.entries(models)) await putCachedAsset(id, new Blob([text]))
    },
    { 'm-clean': model('wavenet'), 'm-lead': model('lstm') },
  )
  await watchRig(page)
  await powerOn(page)

  await page.getByRole('button', { name: 'PRESETS' }).click()
  const list = page.getByRole('dialog', { name: 'PRESETS' })
  await list.locator('input[type=file]').setInputFiles({
    name: 'four.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(PRESET)),
  })
  await expect(page.getByText('Imported "Four Channels"')).toBeVisible()
  await list
    .getByRole('button', { name: /^Load Four Channels|^Four Channels/ })
    .first()
    .click()
  await expect(scenes(page).getByRole('button', { name: '1 Clean' })).toBeVisible()
  await expect.poll(() => assets(page)).toEqual(LOADED)
  expect(await shown(page)).toEqual([0, 0.5])
  await expectNothingToSave(page)
  return problems
}

test('opens, switches and saves a preset with four channels', async ({ page }) => {
  const problems = await openPreset(page)
  const bar = scenes(page)
  await bar.getByRole('button', { name: '2 Lead' }).click()
  await expect.poll(() => shown(page)).toEqual([1, 0.75])
  await expectNothingToSave(page)
  await page.evaluate(() => {
    const { selectChannel, setBlockParams } = (window as any).store.getState()
    selectChannel('a', 2)
    setBlockParams('a', { input_level: 1.1 })
  })
  await page.getByRole('button', { name: 'SAVE', exact: true }).click()
  await expect(page.getByText(/^Saved changes to/)).toBeVisible()

  await page.reload()
  await watchRig(page)
  await powerOn(page)
  await expect(bar.getByRole('button', { name: '2 Lead' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(() => shown(page)).toEqual([2, 1.1])
  // The model that is not here is still in the preset.
  await expect.poll(() => assets(page)).toEqual(LOADED)
  await bar.getByRole('button', { name: '1 Clean' }).click()
  await expect.poll(() => shown(page)).toEqual([0, 0.5])
  await expectNothingToSave(page)
  expect(problems).toEqual([])
})

const channels = (page: Page) =>
  page.evaluate(() =>
    (window as any).store
      .getState()
      .blocks[0].channels.map((c: any) => c && (c.params.input_level ?? null)),
  )

/** Every scene's letter, the current one's included. */
const letters = (page: Page) =>
  page.evaluate(() => {
    const { blocks, scenes: all, activeScene } = (window as any).store.getState()
    return all
      .map((s: any, i: number) => (i === activeScene ? blocks[0] : s.blocks.a)?.channel)
      .map((c: number) => 'ABCD'[c])
      .join('')
  })

test('picks, copies, swaps and clears channels by keyboard', async ({ page }) => {
  const problems = await openPreset(page)
  const card = page.getByRole('button', { name: /channel A - / })
  await card.click()
  const quick = page.getByRole('group', { name: 'Channels' })
  await expect(quick.getByRole('button', { name: /Scenes 1, 3, 4, 5, 6, 7, 8$/ })).toBeVisible()

  // Two by two, between the knobs and the buttons, in the height the panel had anyway.
  const panel = page.locator('[data-tour="block-inspector"]')
  for (const width of [1440, 1280, 1100, 1099, 1024, 1023, 960]) {
    await page.setViewportSize({ width, height: 720 })
    const box = async (of: Locator) => (await of.boundingBox())!
    const [a, d] = [
      await box(quick.getByRole('button', { name: /^Channel A,/ })),
      await box(quick.getByRole('button', { name: /^Channel D,/ })),
    ]
    expect(d.x).toBeGreaterThanOrEqual(a.x + a.width)
    expect(d.y).toBeGreaterThanOrEqual(a.y + a.height)
    const output = await box(panel.getByText('Output', { exact: true }))
    const models = await box(panel.getByRole('button', { name: 'MODELS' }))
    expect(a.x).toBeGreaterThan(output.x + output.width)
    expect((await box(quick)).x + (await box(quick)).width).toBeLessThanOrEqual(models.x)
    expect((await box(quick)).height).toBeLessThanOrEqual((await box(panel)).height)
    const { height } = await box(panel)
    // The same for every block (block-inspector-height.spec.ts). Firefox can report 128.00002.
    expect(height, `panel height at width ${width}`).toBeCloseTo(128, 2)
    await panel
      .locator('[data-tour="channel-selector"]')
      .evaluate((e: HTMLElement) => (e.style.display = 'none'))
    expect((await box(panel)).height).toBeCloseTo(height, 2)
    await panel
      .locator('[data-tour="channel-selector"]')
      .evaluate((e: HTMLElement) => (e.style.display = ''))
  }
  await page.setViewportSize({ width: 1280, height: 720 })

  await quick.getByRole('button', { name: /^Channel A,/ }).focus()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Enter')
  await expect(quick.getByRole('button', { name: /^Channel B, Lead Amp/ })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await expect(quick.getByRole('button', { name: /^Channel B, .*Scenes 1, 2$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /channel B - / })).toBeVisible()
  expect(await letters(page)).toBe('BBAAAAAA')

  await page.getByRole('button', { name: 'Model Details', exact: true }).click()
  const details = page.getByRole('dialog', { name: 'Model Details' })
  const list = details.getByRole('group', { name: 'Channels' })
  await expect(list.getByText('Gone Amp (not on this device)')).toBeVisible()

  /** Open a row's menu and choose, with the keyboard alone. */
  const choose = async (row: string, item: string) => {
    await list.getByRole('button', { name: `Channel ${row} actions` }).focus()
    await page.keyboard.press('Enter')
    const entry = page.getByRole('menuitem', { name: item })
    await expect(entry).toBeVisible()
    for (let i = 0; i < 6; i++) {
      if (await entry.evaluate((e) => e === document.activeElement)) break
      await page.keyboard.press('ArrowDown')
    }
    await expect(entry).toBeFocused()
    await page.keyboard.press('Enter')
  }
  await choose('A', 'Copy A')
  await choose('D', 'Paste A into D')
  await expect.poll(() => channels(page)).toEqual([0.5, 0.75, 1, 0.5])
  await expect.poll(async () => (await assets(page))[3]).toBe('Clean Amp: loaded')
  await choose('C', 'Swap with B')
  await expect.poll(() => channels(page)).toEqual([0.5, 1, 0.75, 0.5])
  await expect
    .poll(async () => (await assets(page)).slice(1, 3))
    .toEqual(['Clean Amp: loaded', 'Lead Amp: loaded'])
  await choose('D', 'Clear D')
  await expect(list.getByRole('button', { name: 'Channel D, empty' })).toBeVisible()

  await list.getByRole('button', { name: 'Channel A actions' }).click()
  await expect(page.getByRole('menuitem', { name: 'Clear A (in use)' })).toBeDisabled()
  // Escape closes the menu, not the details behind it.
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(details).toBeVisible()

  await choose('B', 'Use B in scenes')
  const use = page.getByRole('dialog', { name: /channel B$/ })
  await use.getByRole('button', { name: /^(Scene )?4/ }).click()
  await use.getByRole('button', { name: 'Use B', exact: true }).click()
  await expect.poll(() => letters(page)).toBe('BBABAAAA')
  await details.getByRole('button', { name: 'Close' }).click()

  await page.getByRole('button', { name: 'SAVE', exact: true }).click()
  await expect(page.getByText(/^Saved changes to/)).toBeVisible()
  await page.reload()
  await watchRig(page)
  await powerOn(page)
  await expect.poll(() => letters(page)).toBe('BBABAAAA')
  expect(await channels(page)).toEqual([0.5, 1, 0.75, null])
  expect(problems).toEqual([])
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })
  test('fits, and picks a channel by touch', async ({ page }) => {
    const problems = await openPreset(page)
    // By its name: the card's right half is its on/off button.
    await page.getByRole('button', { name: /channel A - / }).tap({ position: { x: 20, y: 20 } })
    const quick = page.getByRole('group', { name: 'Channels' })
    const third = quick.getByRole('button', { name: /^Channel C,/ })
    await third.scrollIntoViewIfNeeded()
    await third.tap()
    await expect(third).toHaveAttribute('aria-pressed', 'true')
    await page.getByRole('button', { name: 'Model Details', exact: true }).tap()
    const list = page
      .getByRole('dialog', { name: 'Model Details' })
      .getByRole('group', { name: 'Channels' })
    for (const box of [
      await list.boundingBox(),
      await list.getByRole('button', { name: 'Channel D actions' }).boundingBox(),
    ]) {
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(390)
    }
    expect(problems).toEqual([])
  })
})
