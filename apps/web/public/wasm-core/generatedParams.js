// GENERATED FILE - do not edit by hand.
// Produced by scripts/gen-param-schema.mjs from packages/core/param_schema.json.
// Per-effect (and per-model-variant) maps of param symbol -> core param
// index, matching packages/core's GetParamInfo() order exactly. Import these
// instead of hardcoding index constants so a core param-table reorder can't
// silently desync a worklet (issue #51).

export const COMPRESSOR_PARAMS = Object.freeze({
  threshold: 0,
  ratio: 1,
  attack: 2,
  release: 3,
  knee: 4,
  makeup_gain: 5,
  character: 6,
  mix: 7,
  sidechain_hpf: 8,
})

export const MULTIBANDCOMPRESSOR_PARAMS = Object.freeze({
  low_split: 0,
  high_split: 1,
  low_threshold: 2,
  low_ratio: 3,
  low_attack: 4,
  low_release: 5,
  low_gain: 6,
  low_on: 7,
  mid_threshold: 8,
  mid_ratio: 9,
  mid_attack: 10,
  mid_release: 11,
  mid_gain: 12,
  mid_on: 13,
  high_threshold: 14,
  high_ratio: 15,
  high_attack: 16,
  high_release: 17,
  high_gain: 18,
  high_on: 19,
  knee: 20,
  character: 21,
  mix: 22,
})

export const NOISEGATE_PARAMS = Object.freeze({
  threshold: 0,
  hysteresis: 1,
  attack: 2,
  hold: 3,
  release: 4,
  range: 5,
})

export const EQ_PARAMS = Object.freeze({
  band0_frequency: 0,
  band0_gain: 1,
  band0_q: 2,
  band1_frequency: 3,
  band1_gain: 4,
  band1_q: 5,
  band2_frequency: 6,
  band2_gain: 7,
  band2_q: 8,
  band3_frequency: 9,
  band3_gain: 10,
  band3_q: 11,
  low_cut: 12,
  high_cut: 13,
  mode: 14,
  graphic0_gain: 15,
  graphic1_gain: 16,
  graphic2_gain: 17,
  graphic3_gain: 18,
  graphic4_gain: 19,
  graphic5_gain: 20,
  graphic6_gain: 21,
  graphic7_gain: 22,
  graphic8_gain: 23,
  graphic9_gain: 24,
  mix: 25,
  out_level: 26,
  low_slope: 27,
  high_slope: 28,
  band1_type: 29,
  band2_type: 30,
})

export const CHORUS_PARAMS = Object.freeze({ rate: 0, depth: 1, delay: 2, feedback: 3, stereo: 4 })

export const FLANGER_PARAMS = Object.freeze({
  rate: 0,
  depth: 1,
  feedback: 2,
  delay: 3,
  mix: 4,
  polarity: 5,
  spread: 6,
  through_zero: 7,
})

export const PHASER_PARAMS = Object.freeze({ rate: 0, script: 1 })

export const TREMOLO_PARAMS = Object.freeze({
  rate: 0,
  depth: 1,
  shape: 2,
  stereo: 3,
  mode: 4,
  mix: 5,
  bias: 6,
  crossover: 7,
})

export const RINGMOD_PARAMS = Object.freeze({ frequency: 0, drive: 1 })

export const FILTER_PARAMS = Object.freeze({
  type: 0,
  frequency: 1,
  q: 2,
  drive: 3,
  sensitivity: 4,
  mode: 5,
  lfo_rate: 6,
  depth: 7,
  env_attack: 8,
  env_release: 9,
  env_direction: 10,
  wah_voice: 11,
  slope: 12,
})

export const PITCHSHIFTER_PARAMS = Object.freeze({ mode: 0, pitch: 1, detune_cents: 2 })

export const GRANULARDELAY_PARAMS = Object.freeze({
  time: 0,
  grain_size: 1,
  density: 2,
  pitch: 3,
  jitter: 4,
  feedback: 5,
  spread: 6,
  character: 7,
  freeze: 8,
})

export const ROTARY_PARAMS = Object.freeze({
  speed: 0,
  drive: 1,
  horn_level: 2,
  drum_level: 3,
  mic_distance: 4,
  crossover: 5,
  velocity: 6,
  mix: 7,
  spread: 8,
})

export const DELAY_PARAMS = Object.freeze({
  time: 0,
  feedback: 1,
  tone: 2,
  model: 3,
  wow_depth: 4,
  wow_rate: 5,
  stereo_mode: 6,
  width: 7,
  mix: 8,
  level: 9,
  tape_type: 10,
})

export const AMP_PARAMS = Object.freeze({
  input_level: 0,
  output_level: 1,
  slim_size: 2,
  bass: 3,
  mid: 4,
  treble: 5,
  presence: 6,
  match_level: 7,
})

export const REVERB_PARAMS = Object.freeze({
  hall: Object.freeze({
    dry_level: 0,
    early_level: 1,
    late_level: 2,
    size: 3,
    width: 4,
    delay: 5,
    diffuse: 6,
    low_cut: 7,
    low_xo: 8,
    low_mult: 9,
    high_cut: 10,
    high_xo: 11,
    high_mult: 12,
    spin: 13,
    wander: 14,
    decay: 15,
    early_send: 16,
    modulation: 17,
    wet_level: 18,
    duck: 19,
  }),
  room: Object.freeze({
    dry_level: 0,
    early_level: 1,
    early_send: 2,
    late_level: 3,
    size: 4,
    width: 5,
    predelay: 6,
    decay: 7,
    diffuse: 8,
    spin: 9,
    wander: 10,
    in_high_cut: 11,
    early_damp: 12,
    late_damp: 13,
    low_boost: 14,
    boost_freq: 15,
    in_low_cut: 16,
    wet_level: 17,
    duck: 18,
  }),
  plate: Object.freeze({
    dry_level: 0,
    early_level: 1,
    algorithm: 2,
    width: 3,
    predelay: 4,
    decay: 5,
    low_cut: 6,
    high_cut: 7,
    early_damp: 8,
    wet_level: 9,
    duck: 10,
  }),
  'early-reflections': Object.freeze({
    dry_level: 0,
    early_level: 1,
    program: 2,
    size: 3,
    width: 4,
    low_cut: 5,
    high_cut: 6,
    wet_level: 7,
    duck: 8,
  }),
  spring: Object.freeze({
    dry_level: 0,
    decay: 1,
    high_cut: 2,
    width: 3,
    predelay: 4,
    spin: 5,
    wander: 6,
    drive: 7,
    wet_level: 8,
    duck: 9,
    drip: 10,
  }),
})

export const CAB_PARAMS = Object.freeze({ ir_mix: 0, low_cut: 1, high_cut: 2 })

export const MIXER_PARAMS = Object.freeze({
  in0_level: 0,
  in0_pan: 1,
  in1_level: 2,
  in1_pan: 3,
  in2_level: 4,
  in2_pan: 5,
  in3_level: 6,
  in3_pan: 7,
  in0_invert: 8,
  in1_invert: 9,
  in2_invert: 10,
  in3_invert: 11,
  in0_mute: 12,
  in1_mute: 13,
  in2_mute: 14,
  in3_mute: 15,
  in0_solo: 16,
  in1_solo: 17,
  in2_solo: 18,
  in3_solo: 19,
  out_level: 20,
})

export const SYNTH_PARAMS = Object.freeze({
  osc2_detune: 0,
  osc3_detune: 1,
  osc1_level: 2,
  osc2_level: 3,
  osc3_level: 4,
  noise_level: 5,
  ext_level: 6,
  cutoff: 7,
  emphasis: 8,
  contour_amount: 9,
  kbd_track: 10,
  f_attack: 11,
  f_decay: 12,
  f_sustain: 13,
  a_attack: 14,
  a_decay: 15,
  a_sustain: 16,
  release: 17,
  glide: 18,
  mod_mix: 19,
  mod_amount: 20,
  mod_osc: 21,
  mod_filter: 22,
  lfo_rate: 23,
  bend_range: 24,
  velocity: 25,
  tracking_sens: 26,
  character: 27,
  tune: 28,
  blend: 29,
  level: 30,
})

export const LOOPER_PARAMS = Object.freeze({ level: 0, sync: 1, count_in: 2 })
