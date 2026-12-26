import { describe, expect, it } from 'vitest'
import { markdownToText } from './text'

describe('markdownToText', () => {
  it('keeps the words and drops the markup', () => {
    expect(
      markdownToText('Open [the app](https://x.dev) and drop a **`.nam`** file\nonto _Amp_.'),
    ).toBe('Open the app and drop a .nam file onto Amp.')
  })

  it('leaves underscores inside words and paths alone', () => {
    expect(markdownToText('Copy to `~/.vst3`, not my_file_name.')).toBe(
      'Copy to ~/.vst3, not my_file_name.',
    )
  })
})
