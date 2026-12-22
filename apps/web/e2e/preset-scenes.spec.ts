import { test, expect, type Page } from '@playwright/test'

/** Presets with eight scenes (issues #712 and #714). */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('__openaxe_e2e_init')) return
    sessionStorage.setItem('__openaxe_e2e_init', '1')
    localStorage.clear()
    localStorage.setItem('openaxe:factory-setup-dismissed', '1')
    localStorage.setItem('openaxe:onboarding-dismissed', '1')
  })
})

async function powerOn(page: Page) {
  await page
    .getByRole('dialog', { name: 'Power on' })
    .getByRole('button', { name: 'Power on' })
    .click()
  await expect(page.getByRole('button', { name: 'Power off' })).toBeVisible({ timeout: 30000 })
}

/** The second starter preset, which leaves room on the grid. */
async function openToneShaper(page: Page) {
  await page.getByRole('button', { name: 'Next preset' }).click()
  await expect(bar(page).getByRole('button', { name: '1 Flat' })).toBeVisible()
}

const bar = (page: Page) => page.getByRole('group', { name: 'Preset scenes' })
const chorus = (page: Page) => page.getByRole('button', { name: /^Chorus block/ })

test('keeps, names and saves settings per scene', async ({ page }) => {
  const problems: string[] = []
  page.on('console', (m) => {
    if (/\[rig\]|\[bindGraphRig\]|staged apply failed/.test(m.text())) problems.push(m.text())
  })
  await page.goto('/')
  await powerOn(page)
  await openToneShaper(page)

  await page.getByRole('button', { name: 'Add a block at row 1, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await chorus(page).click()
  const mix = page.getByRole('slider', { name: 'Mix', exact: true })
  await mix.press('End')
  const inFirst = await mix.getAttribute('aria-valuenow')

  await bar(page).getByRole('button', { name: '2 Bright' }).click()
  await expect(mix).not.toHaveAttribute('aria-valuenow', inFirst!)
  await bar(page).getByRole('button', { name: '2 Bright' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Name, colour and level' }).click()
  await page.getByRole('textbox', { name: 'Scene name' }).fill('Lead')
  await page.getByRole('button', { name: 'blue', exact: true }).click()
  await page.getByRole('button', { name: 'Done' }).click()

  await bar(page).getByRole('button', { name: '1 Flat' }).click()
  await expect(mix).toHaveAttribute('aria-valuenow', inFirst!)
  await page.getByRole('button', { name: 'SAVE', exact: true }).click()
  await expect(page.getByText(/^Saved changes to/)).toBeVisible()

  await page.reload()
  await powerOn(page)
  await expect(bar(page).getByRole('button', { name: '2 Lead' })).toBeVisible()
  await chorus(page).click()
  await expect(mix).toHaveAttribute('aria-valuenow', inFirst!)
  await bar(page).getByRole('button', { name: '2 Lead' }).click()
  await expect(mix).not.toHaveAttribute('aria-valuenow', inFirst!)
  // A scene change alone is nothing to save.
  await expect(page.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()
  expect(problems).toEqual([])

  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/scenes-desktop.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/scenes-phone.png` })
  }
})

test("copies a block's settings to other scenes, and keys change scene", async ({ page }) => {
  await page.goto('/')
  await powerOn(page)
  await openToneShaper(page)
  await page.getByRole('button', { name: 'Add a block at row 1, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await chorus(page).click()
  const mix = page.getByRole('slider', { name: 'Mix', exact: true })
  await mix.press('End')
  const copied = await mix.getAttribute('aria-valuenow')

  await chorus(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Copy settings to scenes' }).click()
  const dialog = page.getByRole('dialog', { name: /^Copy Chorus/ })
  await dialog.getByRole('button', { name: 'Warm' }).click()
  await dialog.getByRole('button', { name: 'Include bypass' }).click()
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/copy-to-scenes.png` })
  }
  await dialog.getByRole('button', { name: 'Copy', exact: true }).click()
  await expect(dialog).toBeHidden()

  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press('2')
  await expect(mix).not.toHaveAttribute('aria-valuenow', copied!)
  await page.keyboard.press('3')
  await expect(mix).toHaveAttribute('aria-valuenow', copied!)

  await chorus(page).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Remove block' }).click()
  await expect(page.getByText('It was also on in Flat.')).toBeVisible()
})

test('steps through the preset list, saves into it and reverts', async ({ page, isMobile }) => {
  await page.goto('/')
  await powerOn(page)
  await openToneShaper(page)
  const preset = page.getByRole('group', { name: 'Preset', exact: true })
  await expect(page.getByRole('group', { name: 'Scenes', exact: true })).toHaveCount(0)

  // Two presets in the list to move between.
  await page.getByRole('button', { name: 'Add a block at row 1, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await preset.getByRole('button', { name: 'SAVE', exact: true }).click()
  const naming = page.getByRole('dialog', { name: 'Save preset' })
  if (await naming.isVisible()) {
    await naming.getByRole('textbox', { name: 'Preset name' }).fill('First')
    await naming.getByRole('button', { name: 'SAVE' }).click()
  }
  await expect(preset.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()

  // Revert goes back to the saved version and stays on the scene.
  await bar(page).getByRole('button', { name: '4 Mid Boost' }).click()
  await chorus(page).click()
  const mix = page.getByRole('slider', { name: 'Mix', exact: true })
  const before = await mix.getAttribute('aria-valuenow')
  await mix.press('End')
  await expect(mix).not.toHaveAttribute('aria-valuenow', before!)
  await preset.getByRole('button', { name: 'REVERT', exact: true }).click()
  await page.getByRole('button', { name: 'REVERT PRESET' }).click()
  await expect(preset.getByRole('button', { name: 'REVERT', exact: true })).toBeDisabled()
  await expect(bar(page).getByRole('button', { name: '4 Mid Boost' })).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  await chorus(page).click()
  await expect(mix).toHaveAttribute('aria-valuenow', before!)

  // Revert one scene from its menu.
  await mix.press('End')
  await bar(page).getByRole('button', { name: '4 Mid Boost' }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Revert scene' }).click()
  await expect(mix).toHaveAttribute('aria-valuenow', before!)
  await expect(preset.getByRole('button', { name: 'SAVE', exact: true })).toBeDisabled()

  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/preset-bar.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/preset-bar-phone.png` })
    await page.setViewportSize({ width: 1280, height: 800 })
  }

  // The list: tag the preset, move it to slot 1, and stay on it.
  await preset.getByRole('button', { name: 'PRESETS' }).click()
  const list = page.getByRole('dialog', { name: 'PRESETS' })
  // Phones keep these two behind each preset's menu.
  if (isMobile) {
    await list.getByRole('button', { name: 'Actions for Effects Rig' }).click()
    await page.getByRole('button', { name: 'Edit tags', exact: true }).click()
  } else {
    await list
      .getByRole('button', { name: /^Edit tags of/ })
      .first()
      .click()
  }
  await page.keyboard.type(', live')
  await page.keyboard.press('Enter')
  await expect(list.getByText('factory, live')).toBeVisible()
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/preset-list.png` })
  }
  if (isMobile) {
    await list.getByRole('button', { name: 'Actions for Tone Shaper' }).click()
    await page.getByRole('button', { name: 'Move', exact: true }).click()
  } else {
    await list.getByRole('button', { name: 'Move Tone Shaper' }).first().click()
  }
  await list.getByRole('button', { name: 'Swap with Effects Rig' }).click()
  await list.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(preset.getByText(/^0*1\b/)).toBeVisible()

  // Settings that all scenes share say so: the preset's level, and a Send's link.
  await expect(page.getByText('All scenes', { exact: true })).toHaveCount(1)
  if (isMobile) {
    // With a block selected, tapping an empty cell on a phone moves the block there.
    const sheet = page.getByRole('dialog', { name: 'Chorus inspector' })
    await sheet.getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: '+ Add', exact: true }).click()
  } else {
    await page.getByRole('button', { name: 'Add a block at row 2, column 5' }).click()
  }
  await page.getByRole('menuitem', { name: /^Send/ }).first().click({ timeout: 5000 })
  await expect(page.getByText('All scenes', { exact: true })).toHaveCount(2)
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/all-scenes.png` })
  }
})

const oldPreset = (id: string, name: string, kinds: string[], params = {}) => {
  const path = ['IN', ...kinds.map((k) => `${id}-${k}`), 'OUT']
  return {
    id,
    name,
    tags: [],
    favorite: false,
    createdAt: 1,
    updatedAt: 1,
    blocks: kinds.map((kind, col) => ({ id: `${id}-${kind}`, kind, row: 0, col, params })),
    edges: path.slice(1).map((to, i) => ({
      id: `${id}-e${i}`,
      from: { blockId: path[i], port: 0 },
      to: { blockId: to, port: 0 },
    })),
    masterLevel: 1,
    masterMuted: false,
  }
}

/** The database as 0.x left it: one scene with two sounds of one rig, and one of another. */
async function seedOldDatabase(page: Page) {
  await page.goto('/favicon.svg')
  await page.evaluate(
    async ({ presets, slots }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const open = indexedDB.open('openaxe', 9)
        open.onupgradeneeded = () => {
          open.result.createObjectStore('assets')
          for (const name of [
            ...['presets', 'library', 'scenes', 'midi', 'presetBank'],
            ...['media', 'setlists', 'block-presets'],
          ]) {
            open.result.createObjectStore(name, { keyPath: 'id' })
          }
        }
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const tx = db.transaction(['presets', 'scenes', 'presetBank'], 'readwrite')
      for (const preset of presets) tx.objectStore('presets').put(preset)
      const bank = Array.from({ length: 512 }, (_, i) => presets[i]?.id ?? null)
      tx.objectStore('presetBank').put({ id: 'default', version: 1, slots: bank, updatedAt: 1 })
      const scenes = Array.from({ length: 64 }, (_, index) => ({
        index,
        name: index === 0 ? 'My Set' : '',
        slots: index === 0 ? slots : Array(8).fill(null),
      }))
      tx.objectStore('scenes').put({
        ...{ id: 'default', version: 1, scenes, activeScene: 0, activeSlot: 0, updatedAt: 1 },
      })
      await new Promise((resolve, reject) => {
        tx.oncomplete = resolve
        tx.onerror = () => reject(tx.error)
      })
      db.close()
    },
    {
      presets: [
        oldPreset('verse', 'Verse', ['compressor', 'delay'], { mix: 0.1 }),
        oldPreset('solo', 'Solo', ['compressor', 'delay'], { mix: 0.5 }),
        oldPreset('hall', 'Hall', ['reverb']),
      ],
      slots: [0, 1, 2, null, null, null, null, null],
    },
  )
}

test('moves presets from before scenes, reports it, and can restore the old copy', async ({
  page,
  isMobile,
}) => {
  await seedOldDatabase(page)
  await page.goto('/')
  await powerOn(page)
  const report = page.getByRole('dialog', { name: 'Your presets have moved' })
  await expect(report.getByText('Your 3 presets became 2 presets')).toBeVisible()
  await report.getByText('split into 2 presets').click()
  await expect(report.getByText('Slot 3, Hall: preset 2 (Hall), scene 1')).toBeVisible()
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/move-report.png` })
    await page.setViewportSize({ width: 390, height: 844 })
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/move-report-phone.png` })
    await page.setViewportSize({ width: 1280, height: 800 })
  }
  await report.getByRole('button', { name: 'Done' }).click()

  const preset = page.getByRole('group', { name: 'Preset', exact: true })
  await expect(preset.getByText(/^001\s+My Set$/)).toBeVisible()

  // Change something, then bring the old presets back.
  await page.getByRole('button', { name: 'Add a block at row 3, column 5' }).click()
  await page.getByRole('menuitem', { name: 'Chorus', exact: true }).click()
  await preset.getByRole('button', { name: 'SAVE', exact: true }).click()
  // SAVE is also disabled while saving, so wait for the message before reloading.
  await expect(page.getByText('Saved changes to "My Set"')).toBeVisible()
  await page.reload()
  await powerOn(page)
  await expect(chorus(page)).toHaveCount(1)
  await expect(report).toHaveCount(0)

  if (isMobile) await page.getByRole('button', { name: 'Tools & settings' }).click()
  await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await page.getByRole('tab', { name: 'Storage' }).click()
  const settings = page.getByRole('dialog', { name: /settings/i })
  await settings.getByRole('button', { name: 'Restore', exact: true }).click()
  if (process.env.SCENE_SHOTS) {
    await page.screenshot({ path: `${process.env.SCENE_SHOTS}/old-copy-settings.png` })
  }
  await settings.getByRole('button', { name: 'Yes, Restore Old Presets' }).click()
  await powerOn(page)
  await report.getByRole('button', { name: 'Done' }).click()
  await expect(preset.getByText(/^001\s+My Set$/)).toBeVisible()
  await expect(chorus(page)).toHaveCount(0)
})
