import type { ComponentType } from 'react'
import type { Meta, StoryObj } from '@storybook/react'
import {
  BlockIcon,
  CameraIcon,
  CaptureIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  DotsHorizontalIcon,
  ExitFullscreenIcon,
  FullscreenIcon,
  HelpIcon,
  InputIcon,
  LearnIcon,
  MetronomeIcon,
  MidiIcon,
  MixerIcon,
  OutputIcon,
  PauseIcon,
  PlayerIcon,
  PlayIcon,
  PlusIcon,
  PowerIcon,
  RedoIcon,
  RigIcon,
  SettingsIcon,
  TabsIcon,
  TheoryIcon,
  UndoIcon,
  VisualsIcon,
  type BlockKind,
  type IconProps,
} from './index'

const headerIcons: [string, ComponentType<IconProps>][] = [
  ['Rig', RigIcon],
  ['Theory', TheoryIcon],
  ['Tabs', TabsIcon],
  ['Player', PlayerIcon],
  ['Visuals', VisualsIcon],
  ['Capture', CaptureIcon],
  ['Input', InputIcon],
  ['Output', OutputIcon],
  ['MIDI', MidiIcon],
  ['Camera', CameraIcon],
  ['Settings', SettingsIcon],
  ['Power', PowerIcon],
  ['Help', HelpIcon],
  ['Learn', LearnIcon],
  ['Fullscreen', FullscreenIcon],
  ['Exit Fullscreen', ExitFullscreenIcon],
]

const generalIcons: [string, ComponentType<IconProps>][] = [
  ['Mixer', MixerIcon],
  ['More', DotsHorizontalIcon],
  ['Close', CloseIcon],
  ['Chevron Left', ChevronLeftIcon],
  ['Chevron Right', ChevronRightIcon],
  ['Play', PlayIcon],
  ['Pause', PauseIcon],
  ['Plus', PlusIcon],
  ['Metronome', MetronomeIcon],
  ['Undo', UndoIcon],
  ['Redo', RedoIcon],
]

const blockKinds: BlockKind[] = [
  'amp',
  'amp-cab',
  'cab',
  'pedal',
  'outboard',
  'space',
  'mixer',
  'send',
  'return',
  'noise-gate',
  'compressor',
  'multiband-compressor',
  'eq',
  'chorus',
  'flanger',
  'phaser',
  'tremolo',
  'delay',
  'reverb',
  'ring-mod',
  'filter',
  'pitch-shifter',
  'granular-delay',
  'rotary',
  'synth',
  'poly-synth',
  'fm-synth',
  'looper',
]

const gridStyle = {
  display: 'grid',
  gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
  gap: 16,
  color: 'var(--ink-1)',
} as const

const cellStyle = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  gap: 6,
  fontSize: 11,
  fontFamily: 'var(--font-display)',
} as const

const meta = {
  title: 'Icons/Library',
  parameters: { layout: 'centered' },
  tags: ['autodocs'],
} satisfies Meta

export default meta

export const Header: StoryObj = {
  render: () => (
    <div style={gridStyle}>
      {headerIcons.map(([name, Glyph]) => (
        <span key={name} style={cellStyle}>
          <Glyph size={24} />
          {name}
        </span>
      ))}
    </div>
  ),
}

export const General: StoryObj = {
  render: () => (
    <div style={gridStyle}>
      {generalIcons.map(([name, Glyph]) => (
        <span key={name} style={cellStyle}>
          <Glyph size={24} />
          {name}
        </span>
      ))}
    </div>
  ),
}

export const Blocks: StoryObj = {
  render: () => (
    <div style={gridStyle}>
      {blockKinds.map((k) => (
        <span key={k} style={cellStyle}>
          <BlockIcon kind={k} size={24} />
          {k}
        </span>
      ))}
    </div>
  ),
}

export const Sizes: StoryObj = {
  render: () => (
    <div style={{ display: 'flex', gap: 16, alignItems: 'center', color: 'var(--ink-1)' }}>
      <BlockIcon kind="amp" size={12} />
      <BlockIcon kind="amp" size={18} />
      <BlockIcon kind="amp" size={24} />
      <BlockIcon kind="delay" size={12} />
      <BlockIcon kind="delay" size={18} />
      <BlockIcon kind="delay" size={24} />
    </div>
  ),
}
