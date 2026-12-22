# The audio layer and the window.openAxe bridge, for shells that own an audio
# device: desktop, and the planned mobile apps (issue #560). The plugin gets its
# audio from the host and has its own bridge.
#
#   include(packages/shared/shell.cmake)
#   openaxe_add_shell_sources(<library target>)
#
# compiles them into the shell's library. The shell links openaxe_core
# (WHOLE_ARCHIVE) and nlohmann_json itself, and defines what bridge/platform.h
# and bridge/midi_input.h's MidiInput ask for.
set(OPENAXE_SHARED_DIR "${CMAKE_CURRENT_LIST_DIR}")

function(openaxe_add_shell_sources target)
  target_sources(${target} PRIVATE
    "${OPENAXE_SHARED_DIR}/audio/audio.cpp"
    "${OPENAXE_SHARED_DIR}/audio/latency.cpp"
    "${OPENAXE_SHARED_DIR}/bridge/bridge.cpp"
    "${OPENAXE_SHARED_DIR}/bridge/methods.cpp"
    "${OPENAXE_SHARED_DIR}/bridge/midi_router.cpp"
    "${OPENAXE_SHARED_DIR}/src/app_storage.cpp"
    "${OPENAXE_SHARED_DIR}/src/loop_files.cpp"
    "${OPENAXE_SHARED_DIR}/src/secure_storage.cpp"
    "${OPENAXE_SHARED_DIR}/src/storage_bridge.cpp"
    "${OPENAXE_SHARED_DIR}/src/ui_url.cpp")
  target_include_directories(${target} PUBLIC
    "${OPENAXE_SHARED_DIR}/include"
    "${OPENAXE_SHARED_DIR}/audio"
    "${OPENAXE_SHARED_DIR}/bridge")
  # miniaudio is one header, implemented in audio.cpp; nothing else needs it.
  target_include_directories(${target} PRIVATE "${OPENAXE_SHARED_DIR}/audio/third_party/miniaudio")

  if(APPLE)
    # miniaudio's CoreAudio backend, and the Keychain for secure_storage.cpp
    # (Security, with CoreFoundation for its CFString/CFData plumbing).
    target_link_libraries(${target} PRIVATE "-framework CoreAudio" "-framework AudioToolbox"
      "-framework Security" "-framework CoreFoundation")
  elseif(WIN32)
    # miniaudio.h pulls in windows.h, whose min/max macros break std::min and
    # std::max on MSVC (audio.cpp has a matching guard). Advapi32 is the
    # Credential Manager, for secure_storage.cpp.
    target_compile_definitions(${target} PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
    target_link_libraries(${target} PRIVATE Advapi32)
  elseif(ANDROID)
    # miniaudio loads AAudio and OpenSL ES at run time.
    target_link_libraries(${target} PRIVATE dl m)
  elseif(UNIX)
    # miniaudio loads ALSA, PulseAudio and JACK at run time.
    target_link_libraries(${target} PRIVATE pthread m dl)
  endif()
endfunction()
