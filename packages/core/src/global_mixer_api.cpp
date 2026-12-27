#include "openaxe/api.h"
#include "openaxe/global_mixer.h"
#include "openaxe/metronome.h"

struct OpenAxeMetronome {
  openaxe::core::Metronome impl;
};

struct OpenAxeGlobalMixer {
  openaxe::core::GlobalMixer impl;
};

openaxe::core::BarClock& openaxe::core::ClockOf(OpenAxeMetronome& metronome) { return metronome.impl.Clock(); }

extern "C" {

// ── Core Metronome (issues #700) ───────────────────────────────

OpenAxeMetronome* openaxe_metronome_create(void) { return new OpenAxeMetronome(); }

void openaxe_metronome_destroy(OpenAxeMetronome* metronome) { delete metronome; }

void openaxe_metronome_reset(OpenAxeMetronome* metronome, double sample_rate) {
  if (metronome) metronome->impl.Reset(sample_rate);
}

void openaxe_metronome_set_enabled(OpenAxeMetronome* metronome, int32_t enabled) {
  if (metronome) metronome->impl.SetEnabled(enabled != 0);
}

int32_t openaxe_metronome_is_enabled(OpenAxeMetronome* metronome) {
  return metronome && metronome->impl.IsEnabled() ? 1 : 0;
}

void openaxe_metronome_set_bpm(OpenAxeMetronome* metronome, float bpm) {
  if (metronome) metronome->impl.SetBpm(bpm);
}

void openaxe_metronome_set_time_signature(OpenAxeMetronome* metronome, int32_t numerator,
                                          int32_t denominator) {
  if (metronome) metronome->impl.SetTimeSignature(numerator, denominator);
}

void openaxe_metronome_set_volume(OpenAxeMetronome* metronome, float volume) {
  if (metronome) metronome->impl.SetVolume(volume);
}

float openaxe_metronome_get_meter(OpenAxeMetronome* metronome) {
  return metronome ? metronome->impl.GetMeter() : 0.0f;
}

void openaxe_metronome_render(OpenAxeMetronome* metronome, float* out_l, float* out_r,
                              int32_t num_frames) {
  if (metronome) metronome->impl.Render(out_l, out_r, num_frames);
}

void openaxe_metronome_set_host(OpenAxeMetronome* metronome, int32_t playing, double bpm, int32_t numerator,
                                int32_t denominator, double quarters, double bar_start) {
  if (metronome) metronome->impl.SetHost(playing != 0, bpm, numerator, denominator, quarters, bar_start);
}

// ── Global Mixer (issues #700, #697) ───────────────────────────

OpenAxeGlobalMixer* openaxe_global_mixer_create(void) { return new OpenAxeGlobalMixer(); }

void openaxe_global_mixer_destroy(OpenAxeGlobalMixer* mixer) { delete mixer; }

void openaxe_global_mixer_reset(OpenAxeGlobalMixer* mixer, double sample_rate) {
  if (mixer) mixer->impl.Reset(sample_rate);
}

void openaxe_global_mixer_reset_params(OpenAxeGlobalMixer* mixer) {
  if (mixer) mixer->impl.ResetParams();
}

void openaxe_global_mixer_set_channel_level(OpenAxeGlobalMixer* mixer, int32_t channel,
                                            float level) {
  if (mixer) mixer->impl.SetChannelLevel(channel, level);
}

void openaxe_global_mixer_set_channel_pan(OpenAxeGlobalMixer* mixer, int32_t channel, float pan) {
  if (mixer) mixer->impl.SetChannelPan(channel, pan);
}

void openaxe_global_mixer_set_channel_mute(OpenAxeGlobalMixer* mixer, int32_t channel,
                                           int32_t muted) {
  if (mixer) mixer->impl.SetChannelMute(channel, muted != 0);
}

void openaxe_global_mixer_set_channel_solo(OpenAxeGlobalMixer* mixer, int32_t channel,
                                           int32_t solo) {
  if (mixer) mixer->impl.SetChannelSolo(channel, solo != 0);
}

void openaxe_global_mixer_set_channel_output_port(OpenAxeGlobalMixer* mixer, int32_t channel,
                                                  int32_t port) {
  if (mixer) mixer->impl.SetChannelOutputPort(channel, port);
}

void openaxe_global_mixer_set_master_level(OpenAxeGlobalMixer* mixer, float level) {
  if (mixer) mixer->impl.SetMasterLevel(level);
}

void openaxe_global_mixer_set_master_mute(OpenAxeGlobalMixer* mixer, int32_t muted) {
  if (mixer) mixer->impl.SetMasterMute(muted != 0);
}

void openaxe_global_mixer_set_limiter(OpenAxeGlobalMixer* mixer, int32_t enabled) {
  if (mixer) mixer->impl.SetLimiter(enabled != 0);
}

float openaxe_global_mixer_get_channel_meter(OpenAxeGlobalMixer* mixer, int32_t channel,
                                             int32_t side) {
  return mixer ? mixer->impl.GetChannelMeter(channel, side) : 0.0f;
}

float openaxe_global_mixer_get_master_meter(OpenAxeGlobalMixer* mixer, int32_t side) {
  return mixer ? mixer->impl.GetMasterMeter(side) : 0.0f;
}

void openaxe_global_mixer_process(OpenAxeGlobalMixer* mixer,
                                  const float* rig_l, const float* rig_r,
                                  const float* met_l, const float* met_r,
                                  const float* plr_l, const float* plr_r,
                                  const float* tab_l, const float* tab_r,
                                  float* out_l, float* out_r, int32_t num_frames) {
  if (mixer) {
    mixer->impl.Process(rig_l, rig_r, met_l, met_r, plr_l, plr_r, tab_l, tab_r,
                        out_l, out_r, num_frames);
  }
}

void openaxe_global_mixer_process_multi(OpenAxeGlobalMixer* mixer,
                                        const float* const* rig_l_ports,
                                        const float* const* rig_r_ports,
                                        const float* met_l, const float* met_r,
                                        const float* plr_l, const float* plr_r,
                                        const float* tab_l, const float* tab_r,
                                        float* const* out_l_ports,
                                        float* const* out_r_ports,
                                        int32_t num_frames) {
  if (mixer) {
    mixer->impl.ProcessMulti(rig_l_ports, rig_r_ports, met_l, met_r, plr_l, plr_r,
                             tab_l, tab_r, out_l_ports, out_r_ports, num_frames);
  }
}

}  // extern "C"
