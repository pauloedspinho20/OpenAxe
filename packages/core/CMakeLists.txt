cmake_minimum_required(VERSION 3.22)

# issue #54: the root VERSION file is the one source of truth for the
# product's version (see apps/desktop/CMakeLists.txt's comment on the same
# read) - kept in sync with every package.json by scripts/sync-version.mjs.
file(READ "${CMAKE_CURRENT_SOURCE_DIR}/../../VERSION" OPENAXE_VERSION)
string(STRIP "${OPENAXE_VERSION}" OPENAXE_VERSION)

project(openaxe_core VERSION ${OPENAXE_VERSION} LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

option(OPENAXE_BUILD_TESTS "Build packages/core unit tests" OFF)

# Which block kinds this build contains (issue #313). effects.config.json is
# the source of truth; this file is generated from it by
# `node scripts/gen-param-schema.mjs --target=effects` and defines
# OPENAXE_BLOCK_SOURCES (the per-kind DSP sources, omitting anything marked
# compiled:false) and OPENAXE_REVERB_ALGOS_ENABLED. A disabled kind's .cpp is
# never listed here, so it is never handed to the compiler - the matching
# `#if OPENAXE_BLOCK_*` guards in src/engine.cpp remove its call sites.
include("${CMAKE_CURRENT_SOURCE_DIR}/generated/block_sources.cmake")

# src/engine.cpp (issue #14's real-time extern "C" ABI) instantiates
# openaxe::dsp::NamAmp, all 4 permissive reverb algorithms (issue #372), the 4
# DSPark-based dynamics/EQ wrappers (Compressor/Equalizer/NoiseGate/Tremolo)
# and the native Chorus directly - it's the layer that makes those
# already-wrapped families actually produce audio, so unlike the rest of this
# file it does NOT degrade gracefully if NAM_CORE_DIR/DSPARK_DIR
# below turn out to be uninitialized; linking openaxe_core will
# fail with undefined symbols in that case. Run `git submodule update --init
# --recursive` first if that happens. The reverb algorithms themselves need
# no submodule (hand-written, no third-party dependency).
add_library(openaxe_core STATIC
  src/core.cpp
  src/graph_validation.cpp
  src/graph_rig.cpp
  src/engine.cpp
  src/api.cpp
  src/rig_switch.cpp
  src/serialization/json.cpp
  src/serialization/channel_convert.cpp
  src/serialization/rig_state.cpp
  src/serialization/sha256.cpp
  src/serialization/base64.cpp
  ${OPENAXE_BLOCK_SOURCES}
  src/dsp/tone_stack.cpp
  src/dsp/convolver.cpp
  src/dsp/wav.cpp
  src/dsp/pitch_detect.cpp
  # Mono Synth voice (#590). The synth block's own wrapper (synth_block.cpp)
  # is the kind's cppFile in effects.config.json; the voice and the tracker
  # below stay plain core sources (their tests link them directly).
  src/dsp/mono_synth.cpp
  src/dsp/poly_synth.cpp  # the Poly Synth's voices, as above
  src/dsp/fm_synth.cpp    # the FM Synth's voices, as above
  # Audio-to-MIDI tracker (#591), the Mono Synth's note source.
  src/dsp/pitch_tracker.cpp
  src/dsp/synth_midi_queue.cpp
  src/dsp/note_utils.cpp
  src/dsp/capture_align.cpp
  src/midi.cpp
  src/backing_player.cpp
  src/backing_player_api.cpp
  src/midi_synth.cpp
  src/midi_synth_api.cpp
  src/metronome.cpp
  src/global_mixer.cpp
  src/global_mixer_api.cpp
)

target_include_directories(openaxe_core PUBLIC
  $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
  $<INSTALL_INTERFACE:include>
)

target_include_directories(openaxe_core PRIVATE
  "${CMAKE_CURRENT_SOURCE_DIR}/third_party/tinysoundfont"
)

# --- NAM inference wrapper (issue #14) ---
# NeuralAmpModelerCore's own root CMakeLists.txt only builds ITS OWN
# tools/tests (add_subdirectory(tools)) and defines no reusable library
# target. Its documented downstream-integration pattern (tools/CMakeLists.txt)
# is to glob NAM/*.cpp directly into the consumer's own target, which is
# what this does. Eigen/nlohmann include dirs stay PRIVATE: nam_amp.h only
# forward-declares nam::DSP, so consumers of openaxe_core never need
# those paths themselves.
set(NAM_CORE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/nam-core")
if(EXISTS "${NAM_CORE_DIR}/NAM/dsp.cpp")
  file(GLOB NAM_CORE_SOURCES_TOP "${NAM_CORE_DIR}/NAM/*.cpp")
  file(GLOB NAM_CORE_SOURCES_SUB "${NAM_CORE_DIR}/NAM/*/*.cpp")
  target_sources(openaxe_core PRIVATE
    src/dsp/nam_amp.cpp
    ${NAM_CORE_SOURCES_TOP}
    ${NAM_CORE_SOURCES_SUB}
  )
  target_include_directories(openaxe_core PRIVATE
    "${NAM_CORE_DIR}"
    "${NAM_CORE_DIR}/Dependencies/eigen"
    "${NAM_CORE_DIR}/Dependencies/nlohmann"
    # AudioDSPTools' ResamplingContainer (header-only): NamAmp runs a capture
    # at its training rate behind it when the engine rate differs.
    "${NAM_CORE_DIR}/Dependencies/AudioDSPTools"
  )
  target_compile_definitions(openaxe_core PRIVATE NAM_SAMPLE_FLOAT)
  set(OPENAXE_HAS_NAM_CORE TRUE)
else()
  message(WARNING
    "packages/core/third_party/nam-core has no NAM/dsp.cpp - the NAM "
    "inference wrapper will not build. Run: git submodule update --init "
    "--recursive -- packages/core/third_party/nam-core")
endif()

# --- Permissive reverb algorithms (issue #372) ---
# The four algorithmic reverbs (hall/room/plate/early-reflections) are
# hand-written DSP with no third-party dependency. They compile as plain
# C++20 sources straight into openaxe_core (the spring tank already arrives
# via OPENAXE_BLOCK_SOURCES).
if(NOT OPENAXE_REVERB_ALGOS_ENABLED)
  # effects.config.json has reverb compiled:false - skip the four algorithm
  # sources. engine.cpp's OPENAXE_BLOCK_REVERB guards drop the call sites.
  message(STATUS "openaxe_core: reverb disabled by effects.config.json - "
                 "not building the algorithmic reverbs")
else()
  target_sources(openaxe_core PRIVATE
    src/dsp/hall_reverb.cpp
    src/dsp/room_reverb.cpp
    src/dsp/plate_reverb.cpp
    src/dsp/early_reflections.cpp
  )
  set(OPENAXE_HAS_REVERB_ALGOS TRUE)
endif()

# --- DSPark-based dynamics/EQ wrappers (issue #22) ---
# DSPark (third_party/dspark) is a header-only, dependency-free C++20 DSP
# framework. None of its source gets compiled - the wrappers (compressor.cpp/
# equalizer.cpp/noise_gate.cpp/tremolo.cpp) just need its include path and
# drive its processors through the shared DsparkEffect adapter
# (src/dsp/internal/dspark_wrapper.h). Adding a new DSPark-backed block is
# then just a Traits table + a thin concrete class (see compressor.cpp for the
# minimal example); this include path is all the build wiring it needs.
set(DSPARK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/dspark")
if(EXISTS "${DSPARK_DIR}/Effects/Compressor.h")
  target_include_directories(openaxe_core PRIVATE "${DSPARK_DIR}")
  set(OPENAXE_HAS_DSPARK TRUE)
else()
  message(WARNING
    "packages/core/third_party/dspark isn't initialized - the Compressor/"
    "Equalizer/NoiseGate/Tremolo wrappers will not build. Run: "
    "git submodule update --init -- packages/core/third_party/dspark")
endif()

# Signalsmith Stretch + Signalsmith Linear (MIT, header-only) power the
# backing-track player's pitch-preserving speed and transposition (issue
# #205). Pinned submodules: stretch 1.4.0 with the linear 0.6.4 it was
# released against. No platform FFT backend is enabled, so every target
# (desktop, WASM, plugin) uses the same portable code.
set(SIGNALSMITH_STRETCH_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/signalsmith-stretch")
set(SIGNALSMITH_LINEAR_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/signalsmith-linear")
if(EXISTS "${SIGNALSMITH_STRETCH_DIR}/include/signalsmith-stretch/signalsmith-stretch.h"
   AND EXISTS "${SIGNALSMITH_LINEAR_DIR}/include/signalsmith-linear/stft.h")
  target_include_directories(openaxe_core PRIVATE
    "${SIGNALSMITH_STRETCH_DIR}/include"
    "${SIGNALSMITH_LINEAR_DIR}/include")
else()
  message(FATAL_ERROR
    "packages/core/third_party/signalsmith-{stretch,linear} aren't initialized - "
    "the backing-track player needs them. Run: git submodule update --init -- "
    "packages/core/third_party/signalsmith-stretch packages/core/third_party/signalsmith-linear")
endif()

if(EMSCRIPTEN)
  # Web target (issue #22): compiled to WASM, consumed by apps/web via
  # AudioWorklet. Emscripten's exports/link flags only apply to a final
  # linked module, not a static archive - openaxe_core itself stays a
  # plain STATIC library (as every other target links it), and this small
  # executable is what actually gets Emscripten's MODULARIZE treatment.
  # wasm_entry.cpp is deliberately empty; nothing needs a main() for the
  # MODULARIZE=1 factory-function pattern used here.
  # C++ exceptions must be enabled for this target. Emscripten disables them by
  # default, which turns any `throw` into an abort() that takes the whole
  # AudioWorklet down - and the core relies on catching them: NAMCore signals a
  # bad model by throwing, and openaxe::dsp::NamAmp catches that to return a
  # NamLoadError instead (the ABI can't propagate exceptions). Without this, a
  # malformed .nam file killed the audio thread instead of returning an error.
  # -fexceptions (the JS-based implementation) rather than -fwasm-exceptions:
  # universally supported, and the cost lands on unwinding paths, not on
  # openaxe_process.
  target_compile_options(openaxe_core PRIVATE -fexceptions)
  # WASM SIMD (issue #726). -msimd128 lets the compiler vectorise; -msse4.1 makes
  # Emscripten's SSE headers available, so Eigen (the matrix maths in every NAM
  # model) uses its hand-written kernels instead of scalar code. Every browser the
  # web app's bundle targets has it (Safari 16.4, Chrome 91, Firefox 89).
  target_compile_options(openaxe_core PRIVATE -msimd128 -msse4.1)
  add_executable(openaxe_core_wasm src/wasm_entry.cpp)
  target_compile_options(openaxe_core_wasm PRIVATE -fexceptions)
  # WHOLE_ARCHIVE for the same reason the desktop app and the tests need it:
  # NAM's architecture parsers (LSTM/WaveNet/ConvNet/Linear) self-register via
  # static initializers that nothing calls directly, so a plain archive link
  # drops them and every model load fails - silently, with a "bad model" error.
  # This only started to matter once the web app's amp block ran core's own NAM
  # inference (ampWorklet.js) instead of a separate npm engine.
  target_link_libraries(openaxe_core_wasm PRIVATE
    $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  # OUTPUT_NAME stays "openaxe_core": the committed artifacts the web app fetches
  # are openaxe_core.{js,wasm}; renaming the output without an Emscripten
  # rebuild + recommit would break the loader (see api.h's ABI note).
  set_target_properties(openaxe_core_wasm PROPERTIES OUTPUT_NAME "openaxe_core")
  target_link_options(openaxe_core_wasm PRIVATE
    "SHELL:-s MODULARIZE=1"
    "SHELL:-s EXPORT_ES6=1"
    "SHELL:-s ENVIRONMENT=web,worklet"
    "SHELL:-s EXPORT_NAME=OpenAxeCoreModule"
    "SHELL:-s ALLOW_MEMORY_GROWTH=1"
    -fexceptions
    # Extend this list as more of the graph ABI gets used from the browser.
    # Every name here must exist in the linked archive: wasm-ld fails the build
    # on an export it can't find, which is how _openaxe_set_drive_model
    # (removed with the Drive effect) went unnoticed - the compiled artifacts
    # are checked in and nothing rebuilds them automatically. wasm-ld only
    # catches an export listed here that doesn't exist though - the opposite
    # drift (a symbol the web app calls that ISN'T listed here) fails silently
    # at runtime instead, since Emscripten just leaves it undefined on the JS
    # Module object. scripts/check-wasm-exports.mjs (issue #70) catches that
    # direction by diffing every `_openaxe_*`/`_malloc`/`_free` identifier
    # referenced in apps/web against this list - run in CI, and standalone
    # with `--fix` to add any it finds missing (a wasm rebuild is still
    # required after - see scripts/build-core-wasm.sh).
 "SHELL:-s EXPORTED_FUNCTIONS=['_openaxe_graph_create','_openaxe_asset_begin_model','_openaxe_asset_begin_ir_wav','_openaxe_asset_begin_ir','_openaxe_asset_set_source','_openaxe_asset_set_oversampling','_openaxe_set_model_oversampling','_openaxe_get_model_oversampling','_openaxe_asset_step','_openaxe_asset_finish','_openaxe_asset_destroy','_openaxe_asset_commit','_openaxe_set_channel_loading','_openaxe_clear_channel','_openaxe_graph_destroy','_openaxe_add_block','_openaxe_remove_block','_openaxe_move_block','_openaxe_connect','_openaxe_disconnect','_openaxe_reset','_openaxe_process','_openaxe_staged_graph_create','_openaxe_staged_graph_commit','_openaxe_switch_active','_openaxe_set_param','_openaxe_block_param_count','_openaxe_block_param_info','_openaxe_load_nam_model_json','_openaxe_unload_nam_model','_openaxe_block_has_model','_openaxe_block_model_info','_openaxe_block_model_slim_breakpoints','_openaxe_load_ir','_openaxe_unload_ir','_openaxe_block_ir_length','_openaxe_set_reverb_algorithm','_openaxe_set_relay_link','_openaxe_get_relay_link','_openaxe_set_relay_hardware','_openaxe_get_relay_hardware','_openaxe_process_io','_openaxe_set_relay_muted','_openaxe_get_relay_muted','_openaxe_relay_ping_start','_openaxe_relay_ping_poll','_openaxe_set_relay_compensation','_openaxe_get_relay_compensation','_openaxe_get_block_latency','_openaxe_set_reverb_control','_openaxe_set_delay_model','_openaxe_set_synth_block_config','_openaxe_get_synth_block_config','_openaxe_get_synth_block_tracking','_openaxe_set_fm_synth_patch','_openaxe_get_fm_operator_levels','_openaxe_set_fm_solo','_openaxe_synth_block_midi','_openaxe_synth_block_all_notes_off','_openaxe_synth_block_midi_dropped','_openaxe_looper_command','_openaxe_looper_pedal','_openaxe_looper_status','_openaxe_looper_transfer','_openaxe_loop_resample','_openaxe_set_bypass','_openaxe_set_block_input_trim','_openaxe_set_block_output_trim','_openaxe_set_master_level','_openaxe_set_master_muted','_openaxe_set_tuner_muted','_openaxe_get_meter','_openaxe_get_input_meter','_openaxe_get_mixer_input_meter','_openaxe_set_block_tap','_openaxe_set_master_tap','_openaxe_get_master_samples','_openaxe_get_block_samples','_openaxe_get_gain_reduction','_openaxe_get_band_gain_reduction','_openaxe_get_gate_gain','_openaxe_eq_response','_openaxe_detect_pitch','_openaxe_frequency_to_note','_openaxe_midi_mapping_count','_openaxe_midi_get_mapping','_openaxe_midi_add_mapping','_openaxe_midi_clear_mappings','_openaxe_midi_arm_learn','_openaxe_midi_cancel_learn','_openaxe_midi_is_learning','_openaxe_midi_get_learn_target','_openaxe_midi_parse_message','_openaxe_midi_is_trigger_edge','_openaxe_midi_message_matches','_openaxe_midi_handle_message','_openaxe_enable_scenes','_openaxe_scenes_enabled','_openaxe_recall_scene','_openaxe_begin_scene_edit','_openaxe_end_scene_edit','_openaxe_enable_channels','_openaxe_channels_enabled','_openaxe_select_channel','_openaxe_get_channel','_openaxe_channel_used','_openaxe_begin_channel_edit','_openaxe_end_channel_edit','_openaxe_current_scene','_openaxe_set_scene_level','_openaxe_get_scene_level','_openaxe_select_reverb_algorithm','_openaxe_select_delay_model','_openaxe_get_reverb_algorithm','_openaxe_release_unused_types','_openaxe_serialize_state','_openaxe_serialize_state_ex','_openaxe_load_state','_openaxe_state_missing_asset_count','_openaxe_state_missing_asset','_openaxe_state_unsupported_block_count','_openaxe_state_unsupported_block','_openaxe_block_kind_compiled','_openaxe_player_create','_openaxe_player_destroy','_openaxe_player_reset','_openaxe_player_load_begin','_openaxe_player_load_write','_openaxe_player_load_end','_openaxe_player_unload','_openaxe_player_has_track','_openaxe_player_length','_openaxe_player_source_rate','_openaxe_player_play','_openaxe_player_pause','_openaxe_player_is_playing','_openaxe_player_seek','_openaxe_player_position','_openaxe_player_set_speed','_openaxe_player_set_semitones','_openaxe_player_set_volume','_openaxe_player_set_loop','_openaxe_player_get_meter','_openaxe_player_render','_openaxe_player_set_count_in','_openaxe_player_is_counting','_openaxe_synth_create','_openaxe_synth_destroy','_openaxe_synth_reset','_openaxe_synth_sf2_load_begin','_openaxe_synth_sf2_load_write','_openaxe_synth_sf2_load_end','_openaxe_synth_sf2_unload','_openaxe_synth_has_sf2','_openaxe_synth_load_song','_openaxe_synth_unload_song','_openaxe_synth_has_song','_openaxe_synth_duration','_openaxe_synth_play','_openaxe_synth_pause','_openaxe_synth_is_playing','_openaxe_synth_seek','_openaxe_synth_position','_openaxe_synth_set_speed','_openaxe_synth_set_semitones','_openaxe_synth_set_volume','_openaxe_synth_set_loop','_openaxe_synth_set_count_in','_openaxe_synth_is_counting','_openaxe_synth_set_metronome','_openaxe_synth_set_track_mute','_openaxe_synth_set_track_solo','_openaxe_synth_set_track_volume','_openaxe_synth_set_track_pan','_openaxe_synth_set_track_program','_openaxe_synth_set_reverb_mix','_openaxe_synth_set_chorus_mix','_openaxe_synth_get_meter','_openaxe_synth_render','_openaxe_capture_analyze','_openaxe_capture_generate_reference','_openaxe_capture_generate_probe','_openaxe_capture_compute_esr','_openaxe_set_rail_input_config','_openaxe_set_rail_output_config','_openaxe_set_rail_output_low_latency','_openaxe_get_rail_output_hw_code','_openaxe_set_rail_aux_hw_bypass','_openaxe_copy_rail_output','_openaxe_set_rail_live_state','_openaxe_metronome_create','_openaxe_metronome_destroy','_openaxe_metronome_reset','_openaxe_metronome_set_enabled','_openaxe_metronome_is_enabled','_openaxe_metronome_set_bpm','_openaxe_metronome_set_time_signature','_openaxe_metronome_set_volume','_openaxe_metronome_get_meter','_openaxe_metronome_render','_openaxe_global_mixer_create','_openaxe_global_mixer_destroy','_openaxe_global_mixer_reset','_openaxe_global_mixer_reset_params','_openaxe_global_mixer_set_channel_level','_openaxe_global_mixer_set_channel_pan','_openaxe_global_mixer_set_channel_mute','_openaxe_global_mixer_set_channel_solo','_openaxe_global_mixer_set_channel_output_port','_openaxe_global_mixer_set_master_level','_openaxe_global_mixer_set_master_mute','_openaxe_global_mixer_set_limiter','_openaxe_global_mixer_get_channel_meter','_openaxe_global_mixer_get_master_meter','_openaxe_global_mixer_process','_openaxe_global_mixer_process_multi','_openaxe_set_bar_clock','_malloc','_free']"
    # HEAPU8/HEAPF64/HEAP32 are for the amp worklet: it writes a model's JSON
    # into WASM memory as UTF-8 bytes and reads openaxe_block_model_info's
    # double/int32 out-params back out.
    "SHELL:-s EXPORTED_RUNTIME_METHODS=['HEAPF32','HEAPU32','HEAPU8','HEAPF64','HEAP32','UTF8ToString']"
    -O3
  )
elseif(CMAKE_SYSTEM_NAME STREQUAL "iOS")
  # iOS target (issue #17): linked into apps/ios via an XCFramework.
  set_target_properties(openaxe_core PROPERTIES
    FRAMEWORK TRUE
    MACOSX_FRAMEWORK_IDENTIFIER "io.miew.openaxe.core"
  )
elseif(CMAKE_SYSTEM_NAME STREQUAL "Android")
  # Android target (issue #559): the full static engine, like desktop and the
  # plugin. The app's JNI library (apps/android, issue #561) is a shared object,
  # so the archive must be position-independent, and it must link the archive
  # WHOLE_ARCHIVE or NAM's self-registering parsers are dropped.
  set_target_properties(openaxe_core PROPERTIES POSITION_INDEPENDENT_CODE ON)
  # char is unsigned by default on ARM Android, and signed on every other target
  # we build. NAM's resampler (WDL) refuses to compile with it unsigned.
  target_compile_options(openaxe_core PUBLIC -fsigned-char)
else()
  # Native desktop (issue #15) and VST3 plugin (issue #16) both link
  # against the static openaxe_core target directly.
endif()

if(OPENAXE_BUILD_TESTS AND EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/tests/CMakeLists.txt")
  enable_testing()
  add_subdirectory(tests)
endif()
