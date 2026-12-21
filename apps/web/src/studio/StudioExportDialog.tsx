import { useRef, useState } from 'react'
import { Dialog, HardwareButton, Hint, Select } from '@openaxe/ui'
import { useStudioStore } from './studioStore'
import { useTempoStore } from '../state/tempoStore'
import { downloadBlob, encodeStandardMidiFile } from './exportHelpers'
import type { StudioProjectBundle } from './types'

export interface StudioExportDialogProps {
  open: boolean
  onClose: () => void
}

type ExportKind = 'master-wav' | 'stems-wav' | 'midi' | 'bundle'

/** Render a deterministic stereo WAV from project MIDI/click data in-browser. */
function renderProjectWav(
  tracks: ReturnType<typeof useStudioStore.getState>['tracks'],
  bpm: number,
  totalBeats: number,
  bitDepth: 16 | 24 | 32,
  normalize: boolean,
  includeClick: boolean,
  sampleRate = 48000,
): Blob {
  const secPerBeat = 60 / Math.max(30, bpm)
  const numFrames = Math.max(sampleRate, Math.ceil(totalBeats * secPerBeat * sampleRate))
  const left = new Float32Array(numFrames)
  const right = new Float32Array(numFrames)

  // Synthesize MIDI notes deterministically into stereo buffer.
  for (const t of tracks) {
    if (t.mute || t.kind !== 'midi') continue
    for (const n of t.midiNotes) {
      const startSample = Math.floor(n.startBeat * secPerBeat * sampleRate)
      const lenSamples = Math.max(64, Math.floor(n.durationBeats * secPerBeat * sampleRate))
      const freq = 440 * Math.pow(2, (n.pitch - 69) / 12)
      const amp = (n.velocity / 127) * 0.2 * t.volume
      for (let i = 0; i < lenSamples && startSample + i < numFrames; i++) {
        const env =
          i < 120 ? i / 120 : i > lenSamples - 400 ? Math.max(0, (lenSamples - i) / 400) : 1
        const s = Math.sin((2 * Math.PI * freq * i) / sampleRate) * amp * env
        left[startSample + i]! += s
        right[startSample + i]! += s
      }
    }
  }

  if (includeClick) {
    const beatSamples = Math.floor(secPerBeat * sampleRate)
    for (let b = 0; b * beatSamples < numFrames; b++) {
      const start = b * beatSamples
      const freq = b % 4 === 0 ? 1500 : 1000
      for (let i = 0; i < Math.floor(0.04 * sampleRate) && start + i < numFrames; i++) {
        const env = Math.exp(-i / (0.01 * sampleRate))
        const s = Math.sin((2 * Math.PI * freq * i) / sampleRate) * 0.3 * env
        left[start + i]! += s
        right[start + i]! += s
      }
    }
  }

  let scale = 1
  if (normalize) {
    let peak = 0
    for (let i = 0; i < numFrames; i++) {
      const m = Math.max(Math.abs(left[i]!), Math.abs(right[i]!))
      if (m > peak) peak = m
    }
    if (peak > 1e-6) scale = 0.96605 / peak
  }

  const bytesPerSample = bitDepth / 8
  const dataBytes = numFrames * 2 * bytesPerSample
  const buf = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buf)
  const writeStr = (off: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i))
  }
  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, bitDepth === 32 ? 3 : 1, true)
  view.setUint16(22, 2, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2 * bytesPerSample, true)
  view.setUint16(32, 2 * bytesPerSample, true)
  view.setUint16(34, bitDepth, true)
  writeStr(36, 'data')
  view.setUint32(40, dataBytes, true)

  let offset = 44
  for (let i = 0; i < numFrames; i++) {
    for (const sample of [left[i]!, right[i]!]) {
      const v = Math.max(-1, Math.min(1, sample * scale))
      if (bitDepth === 16) {
        view.setInt16(offset, Math.round(v * 32767), true)
        offset += 2
      } else if (bitDepth === 24) {
        const q = Math.round(v * 8388607)
        view.setUint8(offset, q & 0xff)
        view.setUint8(offset + 1, (q >> 8) & 0xff)
        view.setUint8(offset + 2, (q >> 16) & 0xff)
        offset += 3
      } else {
        view.setFloat32(offset, v, true)
        offset += 4
      }
    }
  }
  return new Blob([buf], { type: 'audio/wav' })
}

export function StudioExportDialog({ open, onClose }: StudioExportDialogProps) {
  const projectName = useStudioStore((s) => s.projectName)
  const tracks = useStudioStore((s) => s.tracks)
  const loopEnabled = useStudioStore((s) => s.loopEnabled)
  const loopEndBeat = useStudioStore((s) => s.loopEndBeat)
  const exportBundle = useStudioStore((s) => s.exportBundle)
  const importBundle = useStudioStore((s) => s.importBundle)
  const bpm = useTempoStore((s) => s.bpm)
  const num = useTempoStore((s) => s.timeSignatureNumerator)
  const den = useTempoStore((s) => s.timeSignatureDenominator)

  const [kind, setKind] = useState<ExportKind>('master-wav')
  const [bitDepth, setBitDepth] = useState<16 | 24 | 32>(24)
  const [normalize, setNormalize] = useState(true)
  const [includeClick, setIncludeClick] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)

  const slug = (projectName || 'openaxe-studio').toLowerCase().replace(/[^a-z0-9]+/g, '-')

  const handleExport = () => {
    const maxBeat = Math.max(
      loopEnabled ? loopEndBeat : 16,
      ...tracks.flatMap((t) => [
        ...t.clips.map((c) => c.startBeat + c.lengthBeats),
        ...t.midiNotes.map((n) => n.startBeat + n.durationBeats),
      ]),
    )

    if (kind === 'bundle') {
      const bundle = exportBundle(bpm, num, den)
      const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' })
      downloadBlob(blob, `${slug}.openaxe-studio`)
      setStatus('Exported portable .openaxe-studio project bundle.')
      return
    }
    if (kind === 'midi') {
      const bytes = encodeStandardMidiFile(tracks, bpm)
      downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: 'audio/midi' }), `${slug}.mid`)
      setStatus('Exported Standard MIDI File (.mid).')
      return
    }
    if (kind === 'stems-wav') {
      tracks.forEach((t) => {
        const wav = renderProjectWav([t], bpm, maxBeat, bitDepth, normalize, false)
        const tSlug = t.name.toLowerCase().replace(/[^a-z0-9]+/g, '-')
        downloadBlob(wav, `${slug}-${tSlug}.wav`)
      })
      setStatus(`Exported ${tracks.length} stem WAV file(s).`)
      return
    }
    const wav = renderProjectWav(tracks, bpm, maxBeat, bitDepth, normalize, includeClick)
    downloadBlob(wav, `${slug}-master.wav`)
    setStatus(`Exported ${bitDepth}-bit stereo WAV mixdown.`)
  }

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      const parsed = JSON.parse(await file.text()) as StudioProjectBundle
      importBundle(parsed)
      setStatus(`Imported project "${parsed.name}".`)
    } catch {
      setStatus('Could not parse .openaxe-studio bundle.')
    }
    e.target.value = ''
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="EXPORT & PROJECT BUNDLE"
      width="min(460px, 92vw)"
      mobilePresentation="sheet"
    >
      <Select
        label="Export Type"
        value={kind}
        onChange={(e) => setKind(e.target.value as ExportKind)}
      >
        <option value="master-wav">Master Mixdown (WAV)</option>
        <option value="stems-wav">Individual Track Stems (WAV)</option>
        <option value="midi">Standard MIDI File (.mid)</option>
        <option value="bundle">Portable Project Bundle (.openaxe-studio)</option>
      </Select>

      {(kind === 'master-wav' || kind === 'stems-wav') && (
        <>
          <Select
            label="WAV Format"
            value={String(bitDepth)}
            onChange={(e) => setBitDepth(Number(e.target.value) as 16 | 24 | 32)}
          >
            <option value="16">16-bit PCM</option>
            <option value="24">24-bit PCM</option>
            <option value="32">32-bit IEEE Float</option>
          </Select>
          <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
            <input
              type="checkbox"
              checked={normalize}
              onChange={(e) => setNormalize(e.target.checked)}
            />
            Peak normalize (-0.3 dBFS)
          </label>
          {kind === 'master-wav' && (
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
              <input
                type="checkbox"
                checked={includeClick}
                onChange={(e) => setIncludeClick(e.target.checked)}
              />
              Include metronome click in mixdown
            </label>
          )}
        </>
      )}

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
        <HardwareButton label="Export" tone="on" onClick={handleExport} />
        <HardwareButton
          label="Import .openaxe-studio"
          onClick={() => fileInputRef.current?.click()}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept=".openaxe-studio,.json"
          style={{ display: 'none' }}
          onChange={(e) => void handleImportFile(e)}
        />
      </div>

      {status && <Hint>{status}</Hint>}
    </Dialog>
  )
}
