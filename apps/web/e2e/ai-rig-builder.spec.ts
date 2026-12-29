import { expect, test, type Page } from '@playwright/test'

/** AI Rig Builder end-to-end flow with a deterministic mocked backend (issue #798). */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__openaxe_e2e_init')) {
      sessionStorage.setItem('__openaxe_e2e_init', '1')
      localStorage.clear()
      localStorage.setItem('openaxe:factory-setup-dismissed', '1')
      localStorage.setItem('openaxe:onboarding-dismissed', '1')
    }
    ;(window as unknown as Record<string, unknown>).__openAxeAiTestBackend = {
      kind: 'webllm',
      async ensureLoaded(
        _id: string,
        onProgress?: (p: { phase: string; progress: number }) => void,
      ) {
        onProgress?.({ phase: 'gpu', progress: 1 })
      },
      async generate(_id: string, { prompt }: { prompt: string }) {
        if (prompt.startsWith('Bass rig')) {
          return {
            blueprint: {
              name: 'Three-Way Bass',
              paths: [{ name: 'Clean' }, { name: 'Darkglass + Ampeg' }, { name: 'Metal Zone' }],
              blocks: [
                { id: 'gate', kind: 'noise-gate', preset: 'bass' },
                { id: 'eq', kind: 'eq', path: 1 },
                { id: 'comp', kind: 'compressor', path: 1, preset: 'bass-leveler' },
                { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass bass preamp' },
                { id: 'ampeg', kind: 'amp-cab', path: 2, assetQuery: 'Ampeg bass amp' },
                { id: 'mt', kind: 'pedal', path: 3, assetQuery: 'Boss Metal Zone' },
              ],
              scenes: [
                { name: 'Full', on: ['gate', 'eq', 'comp', 'dg', 'ampeg', 'mt'] },
                { name: 'Clean', on: ['gate', 'eq', 'comp'], paths: [1] },
              ],
            },
            warnings: [],
          }
        }
        return {
          blueprint: {
            name: '5150 Rhythm & Lead',
            tags: ['high-gain', 'metal'],
            notes: 'Boosted 5150 rhythm in Scene 1; adds delay and reverb in Scene 2.',
            blocks: [
              { id: 'ts', kind: 'pedal', assetQuery: 'Ibanez TS9 Tube Screamer' },
              { id: 'amp', kind: 'amp-cab', assetQuery: 'Peavey 5150' },
              { id: 'dly', kind: 'delay', params: { model: 'digital', time: 420, mix: 0.25 } },
              { id: 'rev', kind: 'reverb', params: { reverbAlgorithm: 'hall', wetLevel: 35 } },
            ],
            scenes: [
              { name: 'Rhythm', on: ['ts', 'amp'] },
              { name: 'Lead', on: ['ts', 'amp', 'dly', 'rev'], levelDb: 2 },
            ],
          },
          warnings: [],
        }
      },
      async unload() {},
      async isCached() {
        return true
      },
      async clearCache() {},
    }
  })
})

async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
}

test('generates a two-scene 5150 rig from text and applies it to the live rig', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })

  await page.goto('/')
  await powerOn(page)

  await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /AI RIG BUILDER/i })
  await expect(dialog).toBeVisible()

  await dialog.getByRole('button', { name: /Peavey 5150 with a tubescreamer for scene 1/i }).click()
  await dialog.getByRole('button', { name: 'GENERATE RIG' }).click()

  await expect(dialog.getByText('5150 Rhythm & Lead')).toBeVisible()
  await expect(dialog.getByText(/delay · OFF/i)).toBeVisible()

  await dialog.getByRole('tab', { name: /Scene 2: Lead/i }).click()
  await expect(dialog.getByText(/delay · ON/i)).toBeVisible()

  await dialog.getByRole('button', { name: 'SAVE AS NEW PRESET' }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  const sceneBar = page.getByRole('group', { name: 'Preset scenes' })
  await expect(sceneBar.getByRole('button', { name: '1 Rhythm' })).toBeVisible({ timeout: 10000 })
  await expect(sceneBar.getByRole('button', { name: '2 Lead' })).toBeVisible()
  await sceneBar.getByRole('button', { name: '2 Lead' }).click()

  expect(problems).toEqual([])
})

test('splits a bass rig into three paths and mutes two of them in the clean scene', async ({
  page,
}) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })
  await page.goto('/')
  await powerOn(page)

  await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /AI RIG BUILDER/i })
  await dialog.getByRole('button', { name: /^Bass rig with a gate split/ }).click()
  await dialog.getByRole('button', { name: 'GENERATE RIG' }).click()

  const paths = dialog.getByRole('list', { name: 'Parallel paths' })
  await expect(paths.getByRole('listitem')).toHaveCount(3)
  await dialog.getByRole('button', { name: 'SAVE AS NEW PRESET' }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  const rig = () =>
    page.evaluate(async () => {
      const path = '/src/state/graphStore.ts'
      const { useGraphStore } = await import(/* @vite-ignore */ path)
      const { blocks, edges } = useGraphStore.getState()
      const all = [...blocks.values()] as { kind: string; params: Record<string, number> }[]
      const mixer = all.find((b) => b.kind === 'mixer')
      return {
        blocks: all.length,
        cables: [...edges.values()].length,
        mutes: [0, 1, 2].map((i) => mixer?.params[`in${i}_mute`]),
      }
    })
  await expect.poll(rig).toEqual({ blocks: 7, cables: 10, mutes: [0, 0, 0] })

  const sceneBar = page.getByRole('group', { name: 'Preset scenes' })
  await sceneBar.getByRole('button', { name: '2 Clean' }).click()
  await expect.poll(rig).toEqual({ blocks: 7, cables: 10, mutes: [0, 1, 1] })
  expect(problems).toEqual([])
})
