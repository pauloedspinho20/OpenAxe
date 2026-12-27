import path from 'node:path'
import sharp from 'sharp'
import { describe, expect, it } from 'vitest'
import { fitSentences, LANDING_DIR, renderOgImage, wrap, type OgPicture } from './og'

const MAX_BYTES = 300 * 1024
const shot = (name: string): OgPicture => ({
  file: path.join(LANDING_DIR, 'src/assets/screenshots', `${name}.webp`),
})

describe('wrap', () => {
  it('breaks between words and refuses a word that is too long', () => {
    expect(wrap('Free your chains', 9)).toEqual(['Free your', 'chains'])
    expect(wrap('Troubleshooting', 9)).toBeNull()
  })
})

describe('fitSentences', () => {
  const text = 'One two three. Four five six seven eight. Nine.'

  it('keeps whole sentences only', () => {
    expect(fitSentences(text, 20, 9).join(' ')).toBe(text)
    expect(fitSentences(text, 20, 1)).toEqual(['One two three.'])
    expect(fitSentences('One long sentence that cannot fit.', 10, 1)).toEqual([])
  })

  it("doesn't end a sentence at the dot inside a name", () => {
    expect(fitSentences('Train a .nam model of it. More.', 40, 1)).toEqual([
      'Train a .nam model of it. More.',
    ])
    expect(fitSentences('Uses api.h here. More text follows.', 18, 1)).toEqual(['Uses api.h here.'])
  })
})

describe('renderOgImage', () => {
  const card = { kicker: 'Test', title: 'A title for the card', description: 'Some text.' }

  it.each([
    ['the logo', undefined],
    ['a mockup', shot('device-mac-rig')],
    ['a phone', shot('device-iphone-rig')],
    ['a full page', shot('hero-rig')],
    ['a dialog', shot('effect-delay')],
    ['a cropped screenshot', shot('rig-palette')],
  ])('draws %s at 1200x630, under 300 KB', async (_, picture) => {
    const png = await renderOgImage({ ...card, picture })
    expect(await sharp(png).metadata()).toMatchObject({ format: 'png', width: 1200, height: 630 })
    expect(png.length).toBeLessThan(MAX_BYTES)
  })

  it.each([
    [1280, 640],
    [1080, 1080],
    [1080, 1920],
  ])('draws %ix%i', async (width, height) => {
    const png = await renderOgImage({ ...card, picture: shot('device-trio') }, { width, height })
    expect(await sharp(png).metadata()).toMatchObject({ width, height })
  })

  it('refuses a title that cannot fit and a missing picture', async () => {
    await expect(renderOgImage({ ...card, title: 'word '.repeat(60).trim() })).rejects.toThrow(
      /doesn't fit/,
    )
    await expect(renderOgImage({ ...card, picture: shot('no-such-shot') })).rejects.toThrow()
  })
})
