let soundFontPromise: Promise<Uint8Array> | null = null

/** alphaTab's bundled Sonivox GM SoundFont (Apache-2.0), copied into public/ by its Vite plugin. */
export function loadSoundFont(): Promise<Uint8Array> {
  soundFontPromise ??= fetch('/soundfont/sonivox.sf2')
    .then((r) => {
      if (!r.ok) throw new Error(`SoundFont download failed (${r.status})`)
      return r.arrayBuffer()
    })
    .then((b) => new Uint8Array(b))
    .catch((err) => {
      soundFontPromise = null
      throw err
    })
  return soundFontPromise
}
