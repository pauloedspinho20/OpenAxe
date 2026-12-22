import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test, expect, type Page } from '@playwright/test'

/** A preset whose amp has four channels (issue #730). There are no controls for them yet. */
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
    color: null,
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

test('opens, switches and saves a preset with four channels', async ({ page }) => {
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

  const bar = page.getByRole('group', { name: 'Preset scenes' })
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
  await expect(bar.getByRole('button', { name: '1 Clean' })).toBeVisible()
  await expect.poll(() => assets(page)).toEqual(LOADED)
  expect(await shown(page)).toEqual([0, 0.5])
  await expect(page.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()

  await bar.getByRole('button', { name: '2 Lead' }).click()
  await expect.poll(() => shown(page)).toEqual([1, 0.75])
  await expect(page.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()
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
  await expect(page.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()
  expect(problems).toEqual([])
})
