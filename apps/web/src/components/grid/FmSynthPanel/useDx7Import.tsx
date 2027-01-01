import { useRef, useState, type DragEvent, type ReactNode } from 'react'
import { HardwareButton, Select, toast } from '@openaxe/ui'
import { useBlockPresetStore } from '../../../blockPresets'
import {
  DX7_MAX_BYTES,
  Dx7ImportError,
  dx7PatchFor,
  parseDx7,
  type Dx7Voice,
} from '../../../blockPresets/dx7Import'
import type { EffectParams } from '../../../engine/blocks/Block'
import bar from '../BlockPresetBar/BlockPresetBar.module.css'
import styles from './FmSynthDetailsPanel.module.css'

const KIND = 'fm-synth'

interface Bank {
  blockId: string
  name: string
  voices: Dx7Voice[]
}

export interface Dx7Import {
  button: ReactNode
  /** Stands in for the preset bar while a file is open. */
  bar: ReactNode | null
  dropping: boolean
  /** For the element a file can be dropped on. */
  drop: {
    onDragOver: (e: DragEvent) => void
    onDragLeave: (e: DragEvent) => void
    onDrop: (e: DragEvent) => void
  }
}

/** Opening a DX7 `.syx` file: choosing a voice plays it, and saving keeps it as a block preset. */
export function useDx7Import(blockId: string | null, values: EffectParams): Dx7Import {
  const input = useRef<HTMLInputElement | null>(null)
  const [opened, setOpened] = useState<Bank | null>(null)
  const [index, setIndex] = useState(0)
  const [saving, setSaving] = useState(false)
  const [dropping, setDropping] = useState(false)
  // A file belongs to the block it was opened on.
  const bank = opened?.blockId === blockId ? opened : null
  const store = useBlockPresetStore.getState

  const play = (voices: readonly Dx7Voice[], i: number) => {
    if (!blockId) return
    store().applyParams(blockId, KIND, dx7PatchFor(voices[i]!, values))
    setIndex(i)
  }

  const openFile = async (file: File | undefined) => {
    if (!file || !blockId) return
    try {
      if (file.size > DX7_MAX_BYTES) {
        throw new Dx7ImportError('This file is too large to be a DX7 .syx file')
      }
      const { voices, damaged } = parseDx7(new Uint8Array(await file.arrayBuffer()))
      setOpened({ blockId, name: file.name.replace(/\.[^.]*$/, '') || file.name, voices })
      play(voices, 0)
      if (damaged) toast.warning(`${file.name} is damaged, so some voices may sound wrong`)
    } catch (error) {
      toast.error(error instanceof Dx7ImportError ? error.message : `Could not read ${file.name}`)
    }
  }

  const save = async (all: boolean) => {
    if (!bank || !blockId) return
    setSaving(true)
    try {
      const voice = bank.voices[index]!
      if (all) {
        const presets = await store().createPresets(
          KIND,
          bank.name,
          bank.voices.map((v) => ({ name: v.name, params: dx7PatchFor(v, values) })),
        )
        store().applyPreset(blockId, presets[index]!)
        toast.success(`Saved ${bank.voices.length} presets under “${bank.name}”`)
        setOpened(null)
      } else {
        await store().createPreset(blockId, KIND, voice.name, values)
        toast.success(`Saved block preset “${voice.name}”`)
      }
    } catch {
      toast.error('Could not save the preset')
    } finally {
      setSaving(false)
    }
  }

  const hasFile = (e: DragEvent) => e.dataTransfer.types.includes('Files')

  return {
    button: (
      <>
        <HardwareButton
          label="Import"
          title="Open a DX7 .syx file: one voice or a bank of 32"
          disabled={!blockId}
          onClick={() => input.current?.click()}
        />
        <input
          ref={input}
          type="file"
          accept=".syx"
          className="srOnly"
          tabIndex={-1}
          aria-hidden="true"
          data-testid="dx7-file-input"
          onChange={(e) => {
            void openFile(e.target.files?.[0])
            // So that the same file can be chosen again.
            e.target.value = ''
          }}
        />
      </>
    ),
    bar: bank && (
      <div className={`${bar.bar} ${bar.barFull}`} role="group" aria-label="DX7 import">
        <div className={styles.voices}>
          <Select
            value={String(index)}
            aria-label="DX7 voice"
            label={bank.name}
            onChange={(e) => play(bank.voices, Number(e.target.value))}
          >
            {bank.voices.map((v, i) => (
              <option key={i} value={String(i)}>
                {bank.voices.length > 1 ? `${i + 1}. ${v.name}` : v.name}
              </option>
            ))}
          </Select>
        </div>
        <div className={bar.actions}>
          {bank.voices.length > 1 && (
            <>
              <HardwareButton
                label="Previous"
                disabled={index === 0}
                onClick={() => play(bank.voices, index - 1)}
              />
              <HardwareButton
                label="Next"
                disabled={index === bank.voices.length - 1}
                onClick={() => play(bank.voices, index + 1)}
              />
            </>
          )}
          <HardwareButton
            label="Save"
            title="Save this voice as a block preset"
            disabled={saving}
            onClick={() => void save(false)}
          />
          {bank.voices.length > 1 && (
            <HardwareButton
              label="Save all"
              title={`Save every voice as a block preset, under “${bank.name}”`}
              disabled={saving}
              onClick={() => void save(true)}
            />
          )}
          <HardwareButton label="Done" onClick={() => setOpened(null)} />
        </div>
      </div>
    ),
    dropping,
    drop: {
      onDragOver: (e) => {
        if (!hasFile(e)) return
        e.preventDefault()
        setDropping(true)
      },
      onDragLeave: (e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
      },
      onDrop: (e) => {
        if (!hasFile(e)) return
        e.preventDefault()
        setDropping(false)
        void openFile(e.dataTransfer.files[0])
      },
    },
  }
}
