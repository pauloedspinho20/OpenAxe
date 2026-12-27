# Tests for the desktop audio I/O layer. The callback tests are deterministic
# (fake buffers, no hardware); the open/start/stop test skips on hosts without
# audio devices so it stays green in headless CI.
add_executable(audio_io_test audio_io_test.cpp)
target_include_directories(audio_io_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(audio_io_test PRIVATE
  openaxe_desktop_lib
)
add_test(NAME audio_io COMMAND audio_io_test)

add_executable(bridge_test bridge_test.cpp)
target_include_directories(bridge_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(bridge_test PRIVATE
  openaxe_desktop_lib
)
# bridge_test's TestSlimSizeMutationsWhileStreamRunning loads a genuinely
# slimmable NAM capture so SetSlimSize actually rebuilds NAMCore's buffers
# under the stress (issue #211) - point it at the same example models the core
# tests use.
target_compile_definitions(bridge_test PRIVATE
  NAM_CORE_EXAMPLE_MODELS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/core/third_party/nam-core/example_models"
)
add_test(NAME bridge COMMAND bridge_test)

# Loading models and IRs into a graph that plays (issue #730).
add_executable(live_load_test live_load_test.cpp)
target_link_libraries(live_load_test PRIVATE openaxe_desktop_lib)
target_include_directories(live_load_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/shared/include)
target_compile_definitions(live_load_test PRIVATE
  NAM_CORE_EXAMPLE_MODELS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../../../packages/core/third_party/nam-core/example_models"
)
add_test(NAME live_load COMMAND live_load_test)

# Gapless staged switching (issue #367) through the bridge's Handle*
# interface: staged lifecycle, bookkeeping adoption, discard, busy, and
# error paths. No audio hardware needed (staging never suspends audio).
add_executable(bridge_stage_test bridge_stage_test.cpp)
target_include_directories(bridge_stage_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(bridge_stage_test PRIVATE
  openaxe_desktop_lib
)
add_test(NAME bridge_stage COMMAND bridge_stage_test)

# ThreadSanitizer build for the threading stress tests (issue #211's acceptance
# criterion: mutate-during-process must pass under TSan). Instruments the core,
# the desktop lib, and the test binaries - NOT miniaudio/webview (a TSan build
# of those is slow and they aren't what the stress tests exercise; mixing
# instrumented and uninstrumented code is fine for the races under test). The
# device-gated stress tests skip on hosts without a duplex audio device, so a
# TSan run needs one to be meaningful. Requires a toolchain that ships a TSan
# runtime - Linux GCC/Clang yes; Apple's Clang on macOS links no
# libclang_rt.tsan for arm64, so this is for Linux CI.
option(OPENAXE_DESKTOP_ENABLE_TSAN "Instrument core/lib/tests with ThreadSanitizer" OFF)
if(OPENAXE_DESKTOP_ENABLE_TSAN)
  target_compile_options(openaxe_core PRIVATE -fsanitize=thread -g)
  target_compile_options(nam_desktop_lib PRIVATE -fsanitize=thread -g)
  add_compile_options(-fsanitize=thread -g)
  add_link_options(-fsanitize=thread)
endif()

add_executable(latency_test latency_test.cpp)
target_include_directories(latency_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(latency_test PRIVATE
  openaxe_desktop_lib
)
add_test(NAME latency COMMAND latency_test)

# Regression test for the exit-time SIGABRT: a poll thread calls into AudioIO
# (getTap, like the React UI's ~50ms poll) and must never touch RtCallbackState
# after it is destroyed. The test asserts the correct contract - the poller is
# joined before the AudioIO destructs - so a stray accessor after teardown
# (the original bug) trips AddressSanitizer's use-after-free here.
add_executable(teardown_race_test teardown_race_test.cpp)
target_include_directories(teardown_race_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(teardown_race_test PRIVATE
  openaxe_desktop_lib
)
add_test(NAME teardown_race COMMAND teardown_race_test)

# Loopback UI server hardening (issue #415): path containment (a sibling whose
# name extends the root's prefix) and the Host-header allowlist (DNS
# rebinding). http_server.cpp is compiled into the app executable directly, not
# into openaxe_desktop_lib, so the test pulls it in as its own source.
add_executable(http_server_test http_server_test.cpp ../src/http_server.cpp)
target_include_directories(http_server_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(http_server_test PRIVATE
  openaxe_desktop_lib
)
if(WIN32)
  # http_server.cpp calls raw Winsock (accept/bind/socket/...), which lives in a
  # separate import library on Windows.
  target_link_libraries(http_server_test PRIVATE ws2_32)
endif()
add_test(NAME http_server COMMAND http_server_test)

# Native MIDI input (issue #594): the router a libremidi port feeds, a fake
# port's notes through the core synth, hot-plug add/remove, and the bridge's
# midiInputs/midiSelectInput/midiPoll. No MIDI hardware needed.
add_executable(midi_input_test midi_input_test.cpp)
target_include_directories(midi_input_test PRIVATE ${CMAKE_CURRENT_SOURCE_DIR}/../src)
target_link_libraries(midi_input_test PRIVATE
  openaxe_desktop_lib
)
add_test(NAME midi_input COMMAND midi_input_test)
