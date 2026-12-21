import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useMediaStore } from './mediaStore'
import type { BackingTransport, CoreSynthTransport, PlayerStatus } from './transport'
import type { CoreSynthSong } from './tabs/scoreMidi'

function fakeTransport() {
  let status: PlayerStatus = {
    position: 0,
    length: 48_000 * 10,
    sampleRate: 48_000,
    playing: false,
    meter: 0,
  }
  const ok = async () => status
  const synthStatus: PlayerStatus = {
    position: 0,
    length: 48_000 * 12,
    sampleRate: 48_000,
    playing: false,
    meter: 0,
  }
  const synthOk = async () => ({ ...synthStatus })
  const synth: CoreSynthTransport = {
    loadSoundFont: vi.fn(synthOk),
    unloadSoundFont: vi.fn(async () => {}),
    loadSong: vi.fn(synthOk),
    unloadSong: vi.fn(async () => {}),
    play: vi.fn(async () => ({ ...synthStatus, playing: true })),
    pause: vi.fn(async () => ({ ...synthStatus, playing: false })),
    seek: vi.fn(async (sec: number) => ({
      ...synthStatus,
      position: Math.round(sec * 48_000),
    })),
    setSpeed: vi.fn(synthOk),
    setSemitones: vi.fn(synthOk),
    setVolume: vi.fn(synthOk),
    setLoop: vi.fn(synthOk),
    setCountIn: vi.fn(synthOk),
    setMetronome: vi.fn(synthOk),
    setTrackMute: vi.fn(synthOk),
    setTrackSolo: vi.fn(synthOk),
    setTrackVolume: vi.fn(synthOk),
    setTrackPan: vi.fn(synthOk),
    setTrackProgram: vi.fn(synthOk),
    setReverbMix: vi.fn(synthOk),
    setChorusMix: vi.fn(synthOk),
    status: vi.fn(synthOk),
  }
  const t: BackingTransport & { set(s: Partial<PlayerStatus>): void } = {
    load: vi.fn(async () => status),
    unload: vi.fn(async () => {}),
    play: vi.fn(async () => (status = { ...status, playing: true })),
    pause: vi.fn(async () => (status = { ...status, playing: false })),
    seek: vi.fn(async (frame: number) => (status = { ...status, position: frame })),
    setSpeed: vi.fn(ok),
    setSemitones: vi.fn(ok),
    setVolume: vi.fn(ok),
    setLoop: vi.fn(ok),
    setCountIn: vi.fn(ok),
    status: vi.fn(ok),
    synth,
    set(s) {
      status = { ...status, ...s }
    },
  }
  return t
}

const track = { channels: [new Float32Array(10)], sampleRate: 48_000, frames: 48_000 * 10 }

describe('media store', () => {
  beforeEach(() => {
    useMediaStore.setState({
      items: [],
      activeId: null,
      error: null,
      notice: null,
      transport: null,
      loaded: null,
      loadState: 'idle',
      prepare: null,
      practice: {
        speed: 1,
        semitones: 0,
        volume: 1,
        loopStart: null,
        loopEnd: null,
        loopEnabled: false,
        countInBars: 0,
        bpm: 120,
        beatsPerBar: 4,
      },
      tempoHint: null,
      trainer: { enabled: false, clean: false, step: 0.05, every: 2, target: 1 },
      loopCount: 0,
      position: 0,
      playing: false,
    })
  })

  it('loads decoded audio, applies practice settings and plays', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    useMediaStore.setState({
      practice: { ...useMediaStore.getState().practice, speed: 0.7, semitones: -2 },
    })
    await useMediaStore.getState().loadDecoded('x', track, 1)
    const s = useMediaStore.getState()
    expect(s.loadState).toBe('ready')
    expect(s.duration).toBe(10)
    // Audio decoded by TABS goes to the mixer's TABS channel, not PLAYER.
    expect(t.load).toHaveBeenCalledWith(track, expect.any(Function), 'tabs')
    expect(t.setSpeed).toHaveBeenCalledWith(0.7)
    expect(t.setSemitones).toHaveBeenCalledWith(-2)
    await s.play()
    expect(useMediaStore.getState().playing).toBe(true)
    await useMediaStore.getState().seek(2.5)
    expect(t.seek).toHaveBeenCalledWith(120_000)
  })

  it('clamps controls and orders loop points', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    const s = useMediaStore.getState()
    s.setSpeed(5)
    expect(useMediaStore.getState().practice.speed).toBe(2)
    s.setSemitones(-20)
    expect(useMediaStore.getState().practice.semitones).toBe(-12)
    s.setLoopPoint('start', 6)
    s.setLoopPoint('end', 2)
    const p = useMediaStore.getState().practice
    expect([p.loopStart, p.loopEnd, p.loopEnabled]).toEqual([2, 6, true])
    expect(t.setLoop).toHaveBeenLastCalledWith(96_000, 288_000, true)
  })

  it('runs the speed trainer on each loop pass', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    const s = useMediaStore.getState()
    s.setSpeed(0.8)
    s.setLoop(2, 4, true)
    s.setTrainer({ enabled: true, step: 0.05, every: 1, target: 0.9 })
    useMediaStore.setState({ playing: true, position: 3.9 })
    // The core reports the position jumping back to the loop start.
    s.applyStatus({
      position: 2.05 * 48_000,
      length: 480_000,
      sampleRate: 48_000,
      playing: true,
      meter: 0,
    })
    expect(useMediaStore.getState().loopCount).toBe(1)
    expect(useMediaStore.getState().practice.speed).toBeCloseTo(0.85)
  })

  it('drops the loaded track when the engine (transport) changes', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    useMediaStore.getState().setTransport(fakeTransport())
    expect(useMediaStore.getState().loaded).toBeNull()
    expect(useMediaStore.getState().loadState).toBe('idle')
  })

  it('counts in from the item tempo, or the score tempo when the tabs provide one', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    const s = useMediaStore.getState()
    s.setCountIn({ countInBars: 1, bpm: 100, beatsPerBar: 3 })
    s.setSpeed(0.5)
    await useMediaStore.getState().play()
    // 1 bar of 3/4 at 100 BPM, half speed: 3 clicks 1.2 s apart.
    expect(t.setCountIn).toHaveBeenLastCalledWith(3, 1.2, 3)
    await useMediaStore.getState().pause()
    useMediaStore.setState({ tempoHint: { bpm: 60, beatsPerBar: 4 } })
    useMediaStore.getState().setSpeed(1)
    await useMediaStore.getState().play()
    expect(t.setCountIn).toHaveBeenLastCalledWith(4, 1, 4)
    useMediaStore.getState().setCountIn({ countInBars: 0 })
    await useMediaStore.getState().play()
    expect(t.setCountIn).toHaveBeenLastCalledWith(0, 0.5, 4)
  })

  it('speeds up only after clean passes when the trainer is in clean mode', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    const s = useMediaStore.getState()
    s.setSpeed(0.7)
    s.setTrainer({ enabled: true, clean: true, step: 0.1, every: 2, target: 1 })
    s.reportPass(0.95)
    s.reportPass(0.6) // a sloppy pass resets the streak
    s.reportPass(0.92)
    expect(useMediaStore.getState().practice.speed).toBeCloseTo(0.7)
    s.reportPass(0.97)
    expect(useMediaStore.getState().practice.speed).toBeCloseTo(0.8)
    expect(useMediaStore.getState().lastPass).toBeCloseTo(0.97)
    // Loop wraps alone don't advance it in clean mode.
    useMediaStore.setState({ playing: true, position: 3.9 })
    s.setLoop(2, 4, true)
    s.applyStatus({
      position: 2.05 * 48_000,
      length: 480_000,
      sampleRate: 48_000,
      playing: true,
      meter: 0,
    })
    s.applyStatus({
      position: 3.9 * 48_000,
      length: 480_000,
      sampleRate: 48_000,
      playing: true,
      meter: 0,
    })
    s.applyStatus({
      position: 2.05 * 48_000,
      length: 480_000,
      sampleRate: 48_000,
      playing: true,
      meter: 0,
    })
    expect(useMediaStore.getState().practice.speed).toBeCloseTo(0.8)
  })

  it('adds YouTube and Spotify embeds, deduplicates, rejects invalid URLs, and opens without audio blob', async () => {
    useMediaStore.setState({ items: [], activeId: null, error: null, notice: null })

    await expect(
      useMediaStore.getState().addEmbed({ url: 'https://example.com/not-supported' }),
    ).rejects.toThrow('Enter a valid YouTube or Spotify URL.')

    const yt = await useMediaStore.getState().addEmbed({
      url: 'https://youtu.be/dQw4w9WgXcQ',
      name: 'Backing in A minor',
      artist: 'Jam Channel',
    })
    expect(yt.kind).toBe('audio')
    expect(yt.embed).toEqual({
      provider: 'youtube',
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      embedUrl: 'https://www.youtube.com/embed/dQw4w9WgXcQ?enablejsapi=1&rel=0',
      externalId: 'dQw4w9WgXcQ',
    })

    const dup = await useMediaStore.getState().addEmbed({
      url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    })
    expect(dup.id).toBe(yt.id)
    expect(useMediaStore.getState().notice).toContain('already in the library')

    const sp = await useMediaStore.getState().addEmbed({
      url: 'https://open.spotify.com/track/4uLU6hMCjMI75M1A2tKUQC',
      name: 'Clean Funk Backing',
    })
    expect(sp.embed?.provider).toBe('spotify')

    // Opening an embed succeeds without a backing transport or local blob.
    await useMediaStore.getState().open(yt.id)
    expect(useMediaStore.getState().activeId).toBe(yt.id)
    expect(useMediaStore.getState().loadState).toBe('idle')
    expect(useMediaStore.getState().error).toBeNull()
  })

  it('hot-swaps decoded audio at the target position without replaying count-in', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    useMediaStore.setState({
      practice: {
        ...useMediaStore.getState().practice,
        speed: 0.75,
        semitones: -1,
        volume: 0.8,
        loopStart: 2,
        loopEnd: 8,
        loopEnabled: true,
        countInBars: 2,
      },
      playing: true,
      position: 4.5,
    })

    await useMediaStore.getState().loadDecoded('x', track, 2, {
      seekTo: 4.5,
      resumePlaying: true,
    })

    const s = useMediaStore.getState()
    expect(s.loaded).toEqual({ itemId: 'x', revision: 2 })
    expect(s.loadState).toBe('ready')
    expect(s.position).toBe(4.5)
    expect(s.playing).toBe(true)
    expect(t.setSpeed).toHaveBeenCalledWith(0.75)
    expect(t.setSemitones).toHaveBeenCalledWith(-1)
    expect(t.setVolume).toHaveBeenCalledWith(0.8)
    expect(t.setLoop).toHaveBeenCalledWith(96_000, 384_000, true)
    expect(t.seek).toHaveBeenCalledWith(4.5 * 48_000)
    expect(t.setCountIn).toHaveBeenCalledWith(0, 0.5, 4)
    expect(t.play).toHaveBeenCalled()
  })

  it('routes transport calls to CoreSynthTransport after loadSynthSong and cleans up on switch/close', async () => {
    const t = fakeTransport()
    const synth = t.synth!
    useMediaStore.getState().setTransport(t)
    const fakeSong: CoreSynthSong = {
      durationSeconds: 12,
      trackCount: 2,
      trackIsPercussion: new Int32Array([0, 1]),
      eventTimes: new Float64Array([0, 0.5]),
      eventData: new Int32Array([0, 0, 1, 60, 100, 0, 0, 2, 60, 0]),
      clickTimes: new Float64Array([0, 0.5]),
      clickAccents: new Int32Array([1, 0]),
    }

    await useMediaStore.getState().loadSynthSong(
      'song-1',
      fakeSong,
      3,
      { id: 'sf-1', bytes: new Uint8Array([1, 2, 3, 4]) },
      {
        seekTo: 2.5,
        initialState: {
          metronomeEnabled: true,
          metronomeVolume: 0.6,
          reverbMix: 0.3,
          chorusMix: 0.15,
          trackMutes: [false, true],
          trackSolos: [true, false],
          trackVolumes: [0.8, 0.5],
          trackPans: [-0.25, 0],
          trackPrograms: [29, -1],
        },
      },
    )

    expect(useMediaStore.getState().playbackBackend).toBe('synth')
    expect(useMediaStore.getState().loadState).toBe('ready')
    expect(synth.loadSoundFont).toHaveBeenCalled()
    expect(synth.loadSong).toHaveBeenCalledWith(fakeSong)
    expect(synth.setTrackMute).toHaveBeenCalledWith(1, true)
    expect(synth.setTrackSolo).toHaveBeenCalledWith(0, true)
    expect(synth.setMetronome).toHaveBeenCalledWith(true, 0.6)
    expect(synth.setReverbMix).toHaveBeenCalledWith(0.3)
    expect(synth.setChorusMix).toHaveBeenCalledWith(0.15)
    expect(synth.seek).toHaveBeenCalledWith(2.5)

    useMediaStore.getState().setSpeed(0.75)
    useMediaStore.getState().setSemitones(-2)
    useMediaStore.getState().setVolume(0.9)
    useMediaStore.getState().setLoop(1, 5, true)
    await useMediaStore.getState().play()
    await useMediaStore.getState().seek(4)
    await useMediaStore.getState().pause()

    expect(synth.setSpeed).toHaveBeenCalledWith(0.75)
    expect(synth.setSemitones).toHaveBeenCalledWith(-2)
    expect(synth.setVolume).toHaveBeenCalledWith(0.9)
    expect(synth.setLoop).toHaveBeenCalledWith(1, 5, true)
    expect(synth.play).toHaveBeenCalled()
    // Synth seek takes seconds directly (not sample frames).
    expect(synth.seek).toHaveBeenCalledWith(4)
    expect(synth.pause).toHaveBeenCalled()
    expect(t.play).not.toHaveBeenCalled()

    await useMediaStore.getState().loadDecoded('song-1', track, 4)
    expect(useMediaStore.getState().playbackBackend).toBe('player')

    await useMediaStore.getState().close()
    expect(synth.unloadSong).toHaveBeenCalled()
  })

  it('scales the count-in to the written beat in compound and cut meters', async () => {
    const t = fakeTransport()
    useMediaStore.getState().setTransport(t)
    await useMediaStore.getState().loadDecoded('x', track, 1)
    useMediaStore.getState().setCountIn({ countInBars: 1 })
    // 6/8 at 120 BPM: six eighth-note clicks, 0.25 s apart.
    useMediaStore.setState({ tempoHint: { bpm: 120, beatsPerBar: 6, beatUnit: 8 } })
    await useMediaStore.getState().play()
    expect(t.setCountIn).toHaveBeenLastCalledWith(6, 0.25, 6)
    await useMediaStore.getState().pause()
    // 2/2: half-note clicks twice as slow.
    useMediaStore.setState({ tempoHint: { bpm: 120, beatsPerBar: 2, beatUnit: 2 } })
    await useMediaStore.getState().play()
    expect(t.setCountIn).toHaveBeenLastCalledWith(2, 1, 2)
  })

  it('persists practice from fresh state and never resurrects a closed item', async () => {
    vi.useFakeTimers()
    try {
      const t = fakeTransport()
      useMediaStore.getState().setTransport(t)
      const base = {
        id: 'x',
        kind: 'audio' as const,
        name: 'x',
        fileName: 'x.wav',
        practice: useMediaStore.getState().practice,
      }
      useMediaStore.setState({
        items: [base] as never,
        activeId: 'x',
      })
      useMediaStore.getState().setSpeed(0.8)
      // A newer item update lands inside the debounce window.
      useMediaStore.setState({
        items: useMediaStore.getState().items.map((i) => ({ ...i, favorite: true })) as never,
      })
      await vi.advanceTimersByTimeAsync(500)
      const item = useMediaStore.getState().items[0] as unknown as {
        favorite?: boolean
        practice: { speed: number }
      }
      expect(item.favorite).toBe(true)
      expect(item.practice.speed).toBe(0.8)

      // Closing inside the window cancels the pending write.
      useMediaStore.getState().setSpeed(0.6)
      await useMediaStore.getState().close()
      useMediaStore.setState({ items: [] })
      await vi.advanceTimersByTimeAsync(500)
      expect(useMediaStore.getState().items).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
