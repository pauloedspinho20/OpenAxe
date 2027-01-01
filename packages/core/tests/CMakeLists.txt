# Where the tests find their data files at run time. An Android build runs them
# on a device (issue #559), which cannot see this checkout: there the paths point
# at the copy scripts/android-core-test.sh pushes with adb.
if(ANDROID)
  set(OPENAXE_TEST_DATA_DIR "/data/local/tmp/openaxe-core-test/data")
  set(OPENAXE_TEST_MODELS_DIR "${OPENAXE_TEST_DATA_DIR}/example_models")
  set(OPENAXE_TEST_GOLDEN_DIR "${OPENAXE_TEST_DATA_DIR}/golden")
  set(OPENAXE_TEST_FIXTURES_DIR "${OPENAXE_TEST_DATA_DIR}/data")
  set(OPENAXE_TEST_PARAM_SCHEMA "${OPENAXE_TEST_DATA_DIR}/param_schema.json")
else()
  set(OPENAXE_TEST_MODELS_DIR "${NAM_CORE_DIR}/example_models")
  set(OPENAXE_TEST_GOLDEN_DIR "${CMAKE_CURRENT_SOURCE_DIR}/golden")
  set(OPENAXE_TEST_FIXTURES_DIR "${CMAKE_CURRENT_SOURCE_DIR}/data")
  set(OPENAXE_TEST_PARAM_SCHEMA "${CMAKE_CURRENT_SOURCE_DIR}/../param_schema.json")
endif()

add_executable(graph_validation_test graph_validation_test.cpp)
target_link_libraries(graph_validation_test PRIVATE openaxe_core)
add_test(NAME graph_validation_test COMMAND graph_validation_test)

# effects.config.json's invariants + the loader's drop-and-report path (#313).
# Plain C++ with no vendored dependency, like the graph tests.
add_executable(effects_config_test effects_config_test.cpp)
target_link_libraries(effects_config_test PRIVATE openaxe_core)
add_test(NAME effects_config_test COMMAND effects_config_test)

add_executable(graph_rig_test graph_rig_test.cpp)
target_link_libraries(graph_rig_test PRIVATE openaxe_core)
add_test(NAME graph_rig_test COMMAND graph_rig_test)

# The tone stack is plain DSP with no vendored dependency, so it builds
# unconditionally like the graph tests.
add_executable(wav_test wav_test.cpp)
target_link_libraries(wav_test PRIVATE openaxe_core)
add_test(NAME wav_test COMMAND wav_test)

add_executable(capture_align_test capture_align_test.cpp)
target_link_libraries(capture_align_test PRIVATE openaxe_core)
add_test(NAME capture_align_test COMMAND capture_align_test)

# Backing-track player (issue #205): transport, speed/pitch, loop, rate.
add_executable(backing_player_test backing_player_test.cpp)
target_link_libraries(backing_player_test PRIVATE openaxe_core)
add_test(NAME backing_player_test COMMAND backing_player_test)

# C++ SoundFont2 MIDI synth: SF2 load, real-time mute/solo, speed, loop, FX.
add_executable(midi_synth_test midi_synth_test.cpp)
target_link_libraries(midi_synth_test PRIVATE openaxe_core)
add_test(NAME midi_synth_test COMMAND midi_synth_test)

add_executable(convolver_test convolver_test.cpp)
target_link_libraries(convolver_test PRIVATE openaxe_core)
add_test(NAME convolver_test COMMAND convolver_test)

# Phase-2 DSP kinds (issue #268) are plain C++ with no vendored dependency,
# but each one's test links the DSP its kind owns - so a kind that
# effects.config.json compiled out has no test to build either (issue #313).
# The OPENAXE_BLOCK_* flags come from generated/block_sources.cmake.
if(OPENAXE_BLOCK_RING_MOD)
  add_executable(ring_mod_test ring_mod_test.cpp)
  target_link_libraries(ring_mod_test PRIVATE openaxe_core)
  add_test(NAME ring_mod_test COMMAND ring_mod_test)
endif()

if(OPENAXE_BLOCK_FLANGER)
  add_executable(flanger_test flanger_test.cpp)
  target_link_libraries(flanger_test PRIVATE openaxe_core)
  add_test(NAME flanger_test COMMAND flanger_test)
endif()

if(OPENAXE_BLOCK_FILTER)
  add_executable(filter_test filter_test.cpp)
  target_link_libraries(filter_test PRIVATE openaxe_core)
  add_test(NAME filter_test COMMAND filter_test)
endif()

if(OPENAXE_BLOCK_PITCH_SHIFTER)
  add_executable(pitch_shifter_test pitch_shifter_test.cpp)
  target_link_libraries(pitch_shifter_test PRIVATE openaxe_core)
  add_test(NAME pitch_shifter_test COMMAND pitch_shifter_test)
endif()

if(OPENAXE_BLOCK_GRANULAR_DELAY)
  add_executable(granular_delay_test granular_delay_test.cpp)
  target_link_libraries(granular_delay_test PRIVATE openaxe_core)
  add_test(NAME granular_delay_test COMMAND granular_delay_test)
endif()

if(OPENAXE_BLOCK_ROTARY)
  add_executable(rotary_test rotary_test.cpp)
  target_link_libraries(rotary_test PRIVATE openaxe_core)
  add_test(NAME rotary_test COMMAND rotary_test)
endif()

add_executable(delay_test delay_test.cpp)
target_link_libraries(delay_test PRIVATE openaxe_core)
add_test(NAME delay_test COMMAND delay_test)

add_executable(tone_stack_test tone_stack_test.cpp)
target_link_libraries(tone_stack_test PRIVATE openaxe_core)
add_test(NAME tone_stack_test COMMAND tone_stack_test)

add_executable(api_test api_test.cpp)
target_link_libraries(api_test PRIVATE openaxe_core)
add_test(NAME api_test COMMAND api_test)

# Tuner pitch detection + note mapping (issue #123): pure DSP, no vendored
# dependency — builds unconditionally like wav_test/tone_stack_test.
add_executable(pitch_detect_test pitch_detect_test.cpp)
target_link_libraries(pitch_detect_test PRIVATE openaxe_core)
add_test(NAME pitch_detect_test COMMAND pitch_detect_test)

# The JSON module is dependency-free, so it builds unconditionally. Its header
# lives under src/ (it's private to the library), hence the extra include path.
add_executable(json_test json_test.cpp)
target_include_directories(json_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(json_test PRIVATE openaxe_core)
add_test(NAME json_test COMMAND json_test)

if(OPENAXE_HAS_NAM_CORE)
  # Rig-state round-trip (issue #119) drives the full engine - amp-family
  # blocks, the permissive reverb algorithms (issue #372) and DSPark effects
  # all get instantiated - so it needs every DSP family present, like
  # engine_test below. WHOLE_ARCHIVE for
  # the same reason nam_amp_test does: NAMCore's architecture parsers
  # self-register via static initializers nothing else references directly.
  add_executable(api_state_test api_state_test.cpp)
  target_link_libraries(api_state_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  add_test(NAME api_state_test COMMAND api_state_test)
endif()

if(OPENAXE_HAS_NAM_CORE AND OPENAXE_HAS_REVERB_ALGOS AND OPENAXE_HAS_DSPARK)
  # Embedded-asset state round-trip (issue #120): a rig with a real NAM model
  # and a real IR serialized with embed_assets=1 must restore bit-identically
  # into a fresh graph whose source files are gone. Same linking story as
  # api_realtime_test below - full engine, whole archive, example models dir.
  add_executable(api_state_assets_test api_state_assets_test.cpp)
  # src/ include path: the test also drives the serialization-private
  # sha256/base64 helpers directly (same pattern as json_test).
  target_include_directories(api_state_assets_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
  target_link_libraries(api_state_assets_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  target_compile_definitions(api_state_assets_test PRIVATE
    NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME api_state_assets_test COMMAND api_state_assets_test)
else()
  message(WARNING "Skipping api_state_assets_test - nam-core/dspark submodules must all be initialized (reverb algorithms need no submodule since #372)")
endif()

if(OPENAXE_HAS_NAM_CORE AND OPENAXE_HAS_REVERB_ALGOS AND OPENAXE_HAS_DSPARK)
  # Automation slot map (issue #121): binds slots to real blocks of several
  # kinds (compressor/delay/tremolo wrappers), so like api_state_assets_test
  # it needs every DSP family present. WHOLE_ARCHIVE for NAMCore's
  # self-registering parsers, and src/ on the include path for the C++-level
  # LoadState stats assertions.
  add_executable(api_automation_slots_test api_automation_slots_test.cpp)
  target_include_directories(api_automation_slots_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
  target_link_libraries(api_automation_slots_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  # The slim-size Tier-2 guard case loads a real slimmable capture from the
  # NAM example models, so it needs the same dir define as api_realtime_test.
  target_compile_definitions(api_automation_slots_test PRIVATE
    NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME api_automation_slots_test COMMAND api_automation_slots_test)
else()
  message(WARNING "Skipping api_automation_slots_test - nam-core/dspark submodules must all be initialized (reverb algorithms need no submodule since #372)")
endif()

add_executable(api_midi_test api_midi_test.cpp)
target_link_libraries(api_midi_test PRIVATE openaxe_core)
add_test(NAME api_midi_test COMMAND api_midi_test)

add_executable(multi_io_global_mixer_test multi_io_global_mixer_test.cpp)
target_link_libraries(multi_io_global_mixer_test PRIVATE openaxe_core)
add_test(NAME multi_io_global_mixer_test COMMAND multi_io_global_mixer_test)

add_executable(output_limiter_test output_limiter_test.cpp)
target_link_libraries(output_limiter_test PRIVATE openaxe_core)
add_test(NAME output_limiter_test COMMAND output_limiter_test)

add_executable(rail_level_test rail_level_test.cpp)
target_link_libraries(rail_level_test PRIVATE openaxe_core)
add_test(NAME rail_level_test COMMAND rail_level_test)

add_executable(rail_align_test rail_align_test.cpp)
target_link_libraries(rail_align_test PRIVATE openaxe_core)
add_test(NAME rail_align_test COMMAND rail_align_test)

add_executable(key_input_test key_input_test.cpp)
target_link_libraries(key_input_test PRIVATE openaxe_core)
add_test(NAME key_input_test COMMAND key_input_test)

if(OPENAXE_HAS_NAM_CORE)
  add_executable(nam_amp_test nam_amp_test.cpp)
  # WHOLE_ARCHIVE: NAMCore's architecture parsers (LSTM, WaveNet, ConvNet,
  # Linear) self-register via static initializers with no other symbol this
  # test references directly. A plain static-archive link only pulls object
  # files that resolve an undefined symbol, so those registration-only
  # translation units get silently dropped and get_dsp() fails at runtime
  # with "No config parser registered for architecture: ...". Force the
  # whole openaxe_core archive in so every registration actually runs.
  target_link_libraries(nam_amp_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  target_compile_definitions(nam_amp_test PRIVATE
    NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME nam_amp_test COMMAND nam_amp_test)

  # CPU time per buffer (issue #559). A measurement, so not a CTest test.
  add_executable(nam_bench ${CMAKE_CURRENT_SOURCE_DIR}/../tools/nam_bench.cpp)
  target_link_libraries(nam_bench PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
else()
  message(WARNING "Skipping nam_amp_test - packages/core/third_party/nam-core not initialized")
endif()

if(OPENAXE_HAS_NAM_CORE AND OPENAXE_HAS_REVERB_ALGOS AND OPENAXE_HAS_DSPARK)
  # engine.cpp (issue #14's real-time ABI) instantiates NamAmp, all 4
  # permissive reverb algorithms (issue #372), and the 4 DSPark-based
  # wrappers unconditionally - see
  # CMakeLists.txt's comment on openaxe_core - so anything that links it
  # needs all three families present, unlike the single-DSP-family tests
  # above.
  add_executable(engine_test engine_test.cpp)
  target_link_libraries(engine_test PRIVATE openaxe_core)
  add_test(NAME engine_test COMMAND engine_test)

  # Cab IR install leveling (issue #365): hot peak-normalized IRs are leveled
  # to unit energy at load so input->cab stops clipping. Same guard as
  # engine_test - it drives AudioEngine, which needs all three DSP families.
  add_executable(cab_ir_level_test cab_ir_level_test.cpp)
  target_link_libraries(cab_ir_level_test PRIVATE openaxe_core)
  add_test(NAME cab_ir_level_test COMMAND cab_ir_level_test)

  # How long an IR may be, and which WAV header rates are believed. Same guard
  # as above.
  add_executable(cab_ir_limit_test cab_ir_limit_test.cpp)
  target_link_libraries(cab_ir_limit_test PRIVATE openaxe_core)
  add_test(NAME cab_ir_limit_test COMMAND cab_ir_limit_test)

  # Cab post-IR low/high cuts (issue #373): param surface, bit-identical
  # defaults, stopband attenuation, and a truly dry dry-path. Same guard as
  # engine_test - it drives AudioEngine, which needs all three DSP families.
  # Reverb algorithm / delay model switches while playing (issue #711).
  if(OPENAXE_BLOCK_REVERB AND OPENAXE_BLOCK_DELAY)
    add_executable(scene_type_test scene_type_test.cpp)
    target_link_libraries(scene_type_test PRIVATE openaxe_core)
    add_test(NAME scene_reverb_test COMMAND scene_type_test reverb)
    add_test(NAME scene_delay_test COMMAND scene_type_test delay)
  endif()

  # Four channels in the blocks that hold a NAM model or an IR (issue #725).
  add_executable(dc_block_test dc_block_test.cpp)
  target_link_libraries(dc_block_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_compile_definitions(dc_block_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME dc_block_test COMMAND dc_block_test)

  add_executable(channel_test channel_test.cpp)
  target_link_libraries(channel_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_compile_definitions(channel_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME channel_rules_test COMMAND channel_test rules)
  add_test(NAME channel_switch_test COMMAND channel_test switch)
  add_test(NAME channel_cab_test COMMAND channel_test cab)
  add_test(NAME channel_dip_test COMMAND channel_test dip)
  add_test(NAME channel_timing_test COMMAND channel_test timing)

  add_executable(level_match_test level_match_test.cpp)
  target_link_libraries(level_match_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_compile_definitions(level_match_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME level_match_test COMMAND level_match_test)

  add_executable(oversampling_test oversampling_test.cpp)
  target_link_libraries(oversampling_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_compile_definitions(oversampling_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME oversampling_test COMMAND oversampling_test)

  # Channels in the rig state document, version 3 (issue #729).
  add_executable(api_channel_state_test api_channel_state_test.cpp)
  target_link_libraries(api_channel_state_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_compile_definitions(api_channel_state_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME api_channel_state_test COMMAND api_channel_state_test)

  # Documents from before channels, with the examples the web app's converter has too (issue #732).
  add_executable(channel_convert_test channel_convert_test.cpp)
  target_link_libraries(channel_convert_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>")
  target_include_directories(channel_convert_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src/serialization)
  target_compile_definitions(channel_convert_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}"
                             CORE_TEST_DATA_DIR="${OPENAXE_TEST_FIXTURES_DIR}")
  add_test(NAME channel_convert_test COMMAND channel_convert_test)

  # Models and IRs loaded in steps while audio plays (issue #730).
  find_package(Threads REQUIRED)
  add_executable(asset_load_test asset_load_test.cpp)
  target_link_libraries(asset_load_test PRIVATE "$<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>" Threads::Threads)
  target_compile_definitions(asset_load_test PRIVATE NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME asset_load_same_test COMMAND asset_load_test same)
  add_test(NAME asset_load_swap_test COMMAND asset_load_test swap)
  add_test(NAME asset_load_threads_test COMMAND asset_load_test threads)

  # Eight scenes over every block kind and a full grid (issue #711).
  add_executable(scene_test scene_test.cpp)
  target_link_libraries(scene_test PRIVATE openaxe_core)
  add_test(NAME scene_kinds_test COMMAND scene_test kinds)
  add_test(NAME scene_grid_test COMMAND scene_test grid)
  # Scenes through the C API and the rig state document (issue #711).
  add_executable(api_scene_test api_scene_test.cpp)
  target_link_libraries(api_scene_test PRIVATE openaxe_core)
  add_test(NAME api_scene_test COMMAND api_scene_test)

  # Bypass toggles without clicks or replayed audio, over every effect kind
  # (issue #644). WHOLE_ARCHIVE: one case loads a real NAM model.
  add_executable(bypass_test bypass_test.cpp)
  target_link_libraries(bypass_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  target_compile_definitions(bypass_test PRIVATE
    NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME bypass_test COMMAND bypass_test)

  add_executable(cab_cuts_test cab_cuts_test.cpp)
  target_link_libraries(cab_cuts_test PRIVATE openaxe_core)
  add_test(NAME cab_cuts_test COMMAND cab_cuts_test)

  # Golden-audio regression harness (issue #315). Drives AudioEngine over every
  # compiled effect, so it needs the same three families this block guards.
  # WHOLE_ARCHIVE for NAM's self-registering architecture parsers. Reads json.h
  # out of src/ (same pattern as json_test), and is handed its golden directory
  # as a define rather than guessing a path relative to cwd - that differs
  # between a bare run and ctest.
  add_executable(dsp_regression_test dsp_regression_test.cpp)
  target_include_directories(dsp_regression_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
  target_link_libraries(dsp_regression_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  target_compile_definitions(dsp_regression_test PRIVATE
    OPENAXE_GOLDEN_DIR="${OPENAXE_TEST_GOLDEN_DIR}")
  add_test(NAME dsp_regression_test COMMAND dsp_regression_test)

  # Faults the golden fingerprint can't show: quiet noise, partial Mix, a settled
  # block, stage switches (issue #723).
  add_executable(dsp_quality_test dsp_quality_test.cpp)
  target_link_libraries(dsp_quality_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  add_test(NAME dsp_quality_test COMMAND dsp_quality_test)

  add_executable(smoothing_test smoothing_test.cpp)
  target_link_libraries(smoothing_test PRIVATE openaxe_core)
  add_test(NAME smoothing_test COMMAND smoothing_test)

  # Concurrent stress for the Tier-1 (any-thread) core surface (issue #211):
  # races openaxe_process against the lock-free param/reverb-control/trim/
  # master-bus calls. Plain link like engine_test - it loads no NAM model, so
  # it doesn't need the whole-archive self-registering-parser treatment.
  add_executable(api_threading_test api_threading_test.cpp)
  target_link_libraries(api_threading_test PRIVATE openaxe_core)
  add_test(NAME api_threading COMMAND api_threading_test)

  # Needs WHOLE_ARCHIVE for the same reason nam_amp_test does (see its own
  # comment above): NAMCore's architecture parsers self-register via static
  # initializers with no other referenced symbol, so a plain static-archive
  # link silently drops those object files.
  add_executable(api_realtime_test api_realtime_test.cpp)
  target_link_libraries(api_realtime_test PRIVATE $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>)
  target_compile_definitions(api_realtime_test PRIVATE
    NAM_CORE_EXAMPLE_MODELS_DIR="${OPENAXE_TEST_MODELS_DIR}")
  add_test(NAME api_realtime_test COMMAND api_realtime_test)

  # Gapless staged switching (issue #367): drives the C ABI (commit, fade,
  # drain, session carryover, validation/busy, concurrency). Needs the full
  # engine (delay block for the staged rigs); plain link is enough (no NAM
  # model loads, so no whole-archive parser requirement).
  add_executable(rig_switch_test rig_switch_test.cpp)
  target_link_libraries(rig_switch_test PRIVATE openaxe_core)
  add_test(NAME rig_switch_test COMMAND rig_switch_test)
else()
  message(WARNING "Skipping engine_test/api_realtime_test - nam-core submodule must be initialized (reverb algorithms need no submodule since #372)")
endif()

if(OPENAXE_HAS_REVERB_ALGOS AND OPENAXE_BLOCK_REVERB)
  add_executable(hall_reverb_test hall_reverb_test.cpp)
  target_link_libraries(hall_reverb_test PRIVATE openaxe_core)
  add_test(NAME hall_reverb_test COMMAND hall_reverb_test)

  add_executable(room_reverb_test room_reverb_test.cpp)
  target_link_libraries(room_reverb_test PRIVATE openaxe_core)
  add_test(NAME room_reverb_test COMMAND room_reverb_test)

  add_executable(plate_reverb_test plate_reverb_test.cpp)
  target_link_libraries(plate_reverb_test PRIVATE openaxe_core)
  add_test(NAME plate_reverb_test COMMAND plate_reverb_test)

  add_executable(early_reflections_test early_reflections_test.cpp)
  target_link_libraries(early_reflections_test PRIVATE openaxe_core)
  add_test(NAME early_reflections_test COMMAND early_reflections_test)

  # Joint smoke test: all four algorithms in one executable.
  add_executable(reverb_all_algorithms_test reverb_all_algorithms_test.cpp)
  target_link_libraries(reverb_all_algorithms_test PRIVATE openaxe_core)
  add_test(NAME reverb_all_algorithms_test COMMAND reverb_all_algorithms_test)
else()
  message(WARNING "Skipping permissive reverb tests - reverb is compiled out (effects.config.json)")
endif()

# The hand-rolled spring tank only needs the reverb kind to be compiled.
if(OPENAXE_BLOCK_REVERB)
  add_executable(spring_reverb_test spring_reverb_test.cpp)
  target_link_libraries(spring_reverb_test PRIVATE openaxe_core)
  add_test(NAME spring_reverb_test COMMAND spring_reverb_test)

  # What all five algorithms must share: honest RT60, steady and matched
  # loudness, click-free knobs, the Level param, and schema defaults.
  if(OPENAXE_HAS_REVERB_ALGOS)
    add_executable(reverb_quality_test reverb_quality_test.cpp)
    target_link_libraries(reverb_quality_test PRIVATE openaxe_core)
    target_include_directories(reverb_quality_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
    target_compile_definitions(reverb_quality_test PRIVATE
      OPENAXE_PARAM_SCHEMA="${OPENAXE_TEST_PARAM_SCHEMA}")
    add_test(NAME reverb_quality_test COMMAND reverb_quality_test)
  endif()
endif()

if(OPENAXE_HAS_DSPARK)
  if(OPENAXE_BLOCK_COMPRESSOR)
    add_executable(compressor_test compressor_test.cpp)
    target_link_libraries(compressor_test PRIVATE openaxe_core)
    add_test(NAME compressor_test COMMAND compressor_test)
  endif()

  if(OPENAXE_BLOCK_MULTIBAND_COMPRESSOR)
    add_executable(multiband_compressor_test multiband_compressor_test.cpp)
    target_link_libraries(multiband_compressor_test PRIVATE openaxe_core)
    add_test(NAME multiband_compressor_test COMMAND multiband_compressor_test)
  endif()

  if(OPENAXE_BLOCK_EQ)
    add_executable(equalizer_test equalizer_test.cpp)
    target_link_libraries(equalizer_test PRIVATE openaxe_core)
    add_test(NAME equalizer_test COMMAND equalizer_test)
  endif()

  if(OPENAXE_BLOCK_NOISE_GATE)
    add_executable(noise_gate_test noise_gate_test.cpp)
    target_link_libraries(noise_gate_test PRIVATE openaxe_core)
    add_test(NAME noise_gate_test COMMAND noise_gate_test)
  endif()

  if(OPENAXE_BLOCK_TREMOLO)
    add_executable(tremolo_test tremolo_test.cpp)
    target_link_libraries(tremolo_test PRIVATE openaxe_core)
    add_test(NAME tremolo_test COMMAND tremolo_test)
  endif()

  # The Phaser wrapper backs onto dspark::Phaser voiced as an MXR Phase 90
  # (issue #317), so like the other DSPark wrappers it builds only when that
  # submodule is initialized - and only when the kind is compiled in.
  if(OPENAXE_BLOCK_PHASER)
    add_executable(phaser_test phaser_test.cpp)
    target_link_libraries(phaser_test PRIVATE openaxe_core)
    add_test(NAME phaser_test COMMAND phaser_test)
  endif()
else()
  message(WARNING "Skipping compressor_test/equalizer_test/noise_gate_test/tremolo_test/phaser_test - packages/core/third_party/dspark not initialized")
endif()

if(OPENAXE_BLOCK_CHORUS)
  add_executable(chorus_test chorus_test.cpp)
  target_link_libraries(chorus_test PRIVATE openaxe_core)
  add_test(NAME chorus_test COMMAND chorus_test)
endif()

# Corpus labelling aid for the audio-to-MIDI tracker (issues #589/#591): a
# command-line tool, not part of openaxe_core. It uses DSPark's offline onset
# and pitch detectors directly, so it needs DSPark's headers. The self-test
# checks it on synthetic plucks with known notes.
if(OPENAXE_HAS_DSPARK)
  add_executable(pitch_labeler ${CMAKE_CURRENT_SOURCE_DIR}/../tools/pitch_labeler.cpp)
  target_include_directories(pitch_labeler PRIVATE "${DSPARK_DIR}")
  target_link_libraries(pitch_labeler PRIVATE openaxe_core)
  add_test(NAME pitch_labeler_selftest COMMAND pitch_labeler self-test)
endif()

# Mono Synth voice (issue #590): plain C++ over DSPark's oscillator, ladder,
# envelopes and oversampler, compiled into openaxe_core unconditionally until
# it becomes a grid block (#592).
add_executable(mono_synth_test mono_synth_test.cpp)
target_link_libraries(mono_synth_test PRIVATE openaxe_core)
add_test(NAME mono_synth_test COMMAND mono_synth_test)

# Audio-to-MIDI tracker (issue #591). pitch_tracker_test scores it on a
# generated plucked-string corpus (always runs); the eval header is shared
# with the recorded-corpus evaluation.
add_executable(pitch_tracker_test pitch_tracker_test.cpp)
target_link_libraries(pitch_tracker_test PRIVATE openaxe_core)
add_test(NAME pitch_tracker_test COMMAND pitch_tracker_test)

# Mono Synth block wrapper (issue #592): params, config, MIDI and tracked
# note sources, realtime safety.
if(OPENAXE_BLOCK_SYNTH)
  add_executable(synth_block_test synth_block_test.cpp)
  target_link_libraries(synth_block_test PRIVATE openaxe_core)
  add_test(NAME synth_block_test COMMAND synth_block_test)
endif()

# Poly Synth: the voice engine and its block wrapper.
if(OPENAXE_BLOCK_POLY_SYNTH)
  add_executable(poly_synth_test poly_synth_test.cpp)
  target_link_libraries(poly_synth_test PRIVATE openaxe_core)
  add_test(NAME poly_synth_test COMMAND poly_synth_test)
endif()

# FM Synth (epic #854): the voice engine and its block wrapper.
if(OPENAXE_BLOCK_FM_SYNTH)
  add_executable(fm_synth_test fm_synth_test.cpp)
  target_link_libraries(fm_synth_test PRIVATE openaxe_core)
  add_test(NAME fm_synth_test COMMAND fm_synth_test)
endif()

# Looper block (issue #715): the state table, timing, seams, undo, real-time
# safety, and its place in the engine.
if(OPENAXE_BLOCK_LOOPER)
  add_executable(looper_test looper_test.cpp)
  target_link_libraries(looper_test PRIVATE openaxe_core)
  add_test(NAME looper_test COMMAND looper_test)
endif()

# MIDI into synth blocks (issue #593): parser, lock-free queue, engine
# placement/carry-over, channel filter, all-notes-off, overflow.
add_executable(synth_midi_test synth_midi_test.cpp)
target_link_libraries(synth_midi_test PRIVATE openaxe_core)
add_test(NAME synth_midi_test COMMAND synth_midi_test)
