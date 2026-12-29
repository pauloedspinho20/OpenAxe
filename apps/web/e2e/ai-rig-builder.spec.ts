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

  await dialog.getByRole('button', { name: 'Metal, 2 scenes' }).click()
  await dialog.getByRole('button', { name: 'Generate rig' }).click()

  await expect(dialog.getByText('5150 Rhythm & Lead')).toBeVisible()
  await expect(dialog.getByRole('button', { name: 'Delay, off' })).toBeVisible()

  await dialog.getByRole('radio', { name: /2 Lead/ }).click()
  await expect(dialog.getByRole('button', { name: 'Delay, on' })).toBeVisible()

  await dialog.getByRole('button', { name: 'Save preset' }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  const sceneBar = page.getByRole('group', { name: 'Preset scenes' })
  await expect(sceneBar.getByRole('button', { name: '1 Rhythm' })).toBeVisible({ timeout: 10000 })
  await expect(sceneBar.getByRole('button', { name: '2 Lead' })).toBeVisible()
  await sceneBar.getByRole('button', { name: '2 Lead' }).click()

  expect(problems).toEqual([])
})

/** Every cable is drawn, inside the drawing of the generated rig. */
async function cablesStayInPreview(page: Page) {
  const outside = () =>
    page.getByRole('group', { name: 'Generated rig' }).evaluate((board) => {
      const box = board.getBoundingClientRect()
      const cables = [...board.querySelectorAll(':scope > svg path')]
      const inside = cables.filter((cable) => {
        const at = cable.getBoundingClientRect()
        return (
          at.left >= box.left - 2 &&
          at.right <= box.right + 2 &&
          at.top >= box.top - 2 &&
          at.bottom <= box.bottom + 2
        )
      })
      return [cables.length, inside.length]
    })
  await expect.poll(outside).toEqual([10, 10])
}

test('splits a bass rig into three paths and mutes two of them in the clean scene', async ({
  page,
  isMobile,
}) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })
  await page.goto('/')
  await powerOn(page)

  await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /AI RIG BUILDER/i })
  await dialog.getByRole('button', { name: 'Bass in 3 paths' }).click()
  await dialog.getByRole('button', { name: 'Generate rig' }).click()

  await expect(dialog.getByText('3 captures needed')).toBeVisible()
  await cablesStayInPreview(page)

  // Applied, the live grid behind the dialog has the same block ids as the preview.
  await dialog.getByRole('button', { name: 'Apply to rig' }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })
  // A phone's preset bar has no room for AI RIG while there are unsaved changes.
  await page.getByRole('button', { name: 'PRESETS', exact: true }).click()
  await page.getByRole('button', { name: 'AI BUILDER', exact: true }).click()
  await cablesStayInPreview(page)

  await dialog.getByRole('button', { name: 'Mixer', exact: true }).click()
  if (isMobile) {
    const sheet = page.getByRole('dialog', { name: 'Mixer' })
    await expect(sheet.getByRole('group', { name: 'Metal Zone' })).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
  } else {
    await expect(
      dialog.getByRole('region', { name: 'Mixer settings' }).getByRole('group', { name: 'Clean' }),
    ).toBeVisible()
  }
  await dialog.getByRole('button', { name: 'Save preset' }).click()
  await page
    .getByRole('dialog', { name: 'Unsaved changes' })
    .getByRole('button', { name: /discard|don.t save/i })
    .click()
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
