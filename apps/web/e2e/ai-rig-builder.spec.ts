import { expect, test, type Page } from '@playwright/test'

/** AI Rig Builder end-to-end flow with a deterministic mocked backend (issue #798). */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('__openaxe_e2e_init')) {
      sessionStorage.setItem('__openaxe_e2e_init', '1')
      localStorage.clear()
      localStorage.setItem('openaxe:factory-setup-dismissed', '1')
      localStorage.setItem('openaxe:onboarding-dismissed', '1')
      // The question about searching TONE3000 has a test of its own.
      localStorage.setItem(
        'openaxe-settings',
        JSON.stringify({ state: { aiToneSearch: false }, version: 0 }),
      )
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

/** A signed-in TONE3000 that has one capture for every search. Returns what was searched for. */
const tone = (id: number, title: string, gear: string) => ({
  id,
  title,
  url: `https://www.tone3000.com/tones/${id}`,
  user: { id: 'u', username: 'sam', avatar_url: null, url: '' },
  gear,
  format: 'nam',
  license: 't3k',
  images: null,
  sizes: ['standard'],
  makes: [],
  tags: [],
  description: null,
  models_count: 1,
  downloads_count: 1,
  favorites_count: 0,
})

async function mockTone3000(page: Page): Promise<string[]> {
  const searched: string[] = []
  await page.addInitScript(() => {
    const tokens = { access_token: 'e2e', refresh_token: 'e2e', expires_at: Date.now() + 3_600_000 }
    sessionStorage.setItem('t3k_tokens', JSON.stringify(tokens))
  })
  await page.route('https://www.tone3000.com/api/v1/**', async (route) => {
    const url = new URL(route.request().url())
    const list = (data: unknown[]) =>
      route.fulfill({ json: { data, page: 1, page_size: 50, total: data.length, total_pages: 1 } })
    if (url.pathname.endsWith('/tones/search')) {
      const query = url.searchParams.get('query') ?? ''
      if (!searched.includes(query)) searched.push(query)
      const id = 100 + searched.indexOf(query)
      const gear = url.searchParams.get('gears')?.split('_')[0] ?? 'pedal'
      return list([tone(id, `${query} capture`, gear)])
    }
    if (url.pathname.endsWith('/tones/favorited')) {
      return list([tone(90, 'My Boss Metal Zone', 'pedal')])
    }
    if (/\/tones\/(downloaded|created)$/.test(url.pathname)) return list([])
    if (url.pathname.endsWith('/models')) {
      const id = Number(url.searchParams.get('tone_id'))
      return list([
        {
          id,
          name: `File ${id}`,
          size: 'standard',
          architecture_version: '2',
          model_url: `https://www.tone3000.com/api/v1/files/${id}`,
        },
      ])
    }
    if (url.pathname.includes('/files/')) return route.fulfill({ body: '{}' })
    return route.fulfill({ status: 404, json: {} })
  })
  return searched
}

test('finds the missing captures on TONE3000, gets them at once, and takes one from the browser', async ({
  page,
  isMobile,
}) => {
  const searched = await mockTone3000(page)
  await page.addInitScript(() => {
    localStorage.setItem('openaxe-settings', JSON.stringify({ state: {}, version: 0 }))
  })
  await page.goto('/')
  await powerOn(page)
  await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /AI RIG BUILDER/i })
  await dialog.getByRole('button', { name: 'Bass in 3 paths' }).click()
  await dialog.getByRole('button', { name: 'Generate rig' }).click()

  await expect(dialog.getByText('3 captures needed')).toBeVisible()
  expect(searched).toEqual([])
  await dialog.getByRole('button', { name: 'Search automatically' }).click()
  await dialog.getByRole('button', { name: 'Get captures' }).click()
  // The third is one of the user's favorites, so the catalog isn't asked for it.
  expect(searched).toEqual(['Darkglass bass preamp', 'Ampeg bass amp'])

  const confirm = page.getByRole('dialog', { name: 'GET CAPTURES' })
  await expect(confirm.getByRole('listitem')).toHaveCount(3)
  await expect(confirm.getByText(/Your TONE3000 account/)).toHaveCount(1)
  await confirm.getByRole('button', { name: 'Download 3' }).click()
  await expect(dialog.getByText(/captures? needed/)).toBeHidden()

  // The catalog opens on top, and comes back to the same rig.
  await dialog.getByRole('button', { name: /^Pedal, Boss Metal Zone/ }).click()
  const panel = isMobile
    ? page.getByRole('dialog', { name: /^Pedal/ })
    : dialog.getByRole('region', { name: /^Pedal.* settings/ })
  await panel.getByRole('textbox', { name: 'Search TONE3000' }).fill('Fuzz')
  await panel.getByRole('button', { name: 'Browse TONE3000' }).click()
  const catalog = page.getByRole('dialog', { name: /TONE3000 CATALOG/ })
  await expect(catalog.getByPlaceholder('Search tones')).toHaveValue('Fuzz')
  await page.keyboard.press('Escape')
  await expect(catalog).toBeHidden()
  await expect(panel).toBeVisible()
  await panel.getByRole('button', { name: 'Browse TONE3000' }).click()
  await catalog.getByRole('button', { name: 'USE', exact: true }).click()
  await expect(catalog).toBeHidden()
  await expect(panel.getByText('Using Fuzz capture')).toBeVisible()
})

test('plays another amp in scene 2, from the same block', async ({ page, isMobile }) => {
  await mockTone3000(page)
  await page.goto('/')
  await powerOn(page)
  await page.getByRole('button', { name: 'AI RIG', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: /AI RIG BUILDER/i })
  await dialog.getByRole('button', { name: 'Metal, 2 scenes' }).click()
  await dialog.getByRole('button', { name: 'Generate rig' }).click()

  const panel = isMobile
    ? page.getByRole('dialog', { name: /^Amp/ })
    : dialog.getByRole('region', { name: /^Amp.* settings/ })
  const openAmp = () => dialog.getByRole('button', { name: /^Amp/ }).click()
  const use = async (gear: string) => {
    await panel.getByRole('textbox', { name: 'Search TONE3000' }).fill(gear)
    await panel.getByRole('button', { name: 'Search', exact: true }).click()
    await panel.getByRole('button', { name: `Use: ${gear} capture` }).click()
    await expect(panel.getByText(`Using ${gear} capture`)).toBeVisible()
  }
  await openAmp()
  await use('Zorblax 1')
  if (isMobile) await page.keyboard.press('Escape')
  await dialog.getByRole('radio', { name: /2 Lead/ }).click()
  await openAmp()
  await panel.getByRole('radio', { name: /^Channel B, empty/ }).click()
  await use('Zorblax 2')
  if (isMobile) await page.keyboard.press('Escape')
  await dialog.getByRole('button', { name: 'Save preset' }).click()
  await expect(dialog).toBeHidden({ timeout: 10000 })

  const amp = () =>
    page.evaluate(async () => {
      const path = '/src/state/graphStore.ts'
      const { useGraphStore } = await import(/* @vite-ignore */ path)
      const blocks = [...useGraphStore.getState().blocks.values()] as {
        kind: string
        channel: number
        channels: ({ params: unknown } | null)[]
      }[]
      const found = blocks.filter((b) => b.kind === 'amp-cab')
      return [found.length, found[0]?.channel, found[0]?.channels.filter(Boolean).length]
    })
  await expect.poll(amp).toEqual([1, 0, 2])
  const sceneBar = page.getByRole('group', { name: 'Preset scenes' })
  await sceneBar.getByRole('button', { name: '2 Lead' }).click()
  await expect.poll(amp).toEqual([1, 1, 2])
  // The preset that was saved holds a different file on each channel.
  const files = await page.evaluate(async () => {
    const path = '/src/presets/presetStore.ts'
    const { listPresets } = await import(/* @vite-ignore */ path)
    const preset = (await listPresets()).find((p: { name: string }) => p.name.startsWith('5150'))
    const block = preset.blocks.find((b: { id: string }) => b.id === 'amp')
    return block.channels.map((c: { modelId?: string } | null) => c?.modelId ?? null)
  })
  expect(files[0]).toBeTruthy()
  expect(files[1]).toBeTruthy()
  expect(files[0]).not.toBe(files[1])
  expect(files.slice(2)).toEqual([null, null])
})
