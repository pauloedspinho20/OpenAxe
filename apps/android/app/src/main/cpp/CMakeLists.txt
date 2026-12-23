cmake_minimum_required(VERSION 3.24)

# The Android app's native library: the C++ engine, the shared audio layer and
# bridge, and the JNI functions NativeBridge.kt calls (issue #561).
project(openaxe_android LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_POSITION_INDEPENDENT_CODE ON)

set(REPO_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/../../../../../..")
add_subdirectory("${REPO_ROOT}/packages/core" core)

include(FetchContent)
set(JSON_BuildTests OFF CACHE BOOL "" FORCE)
# Same pin as apps/desktop, packages/shared and packages/vst3.
FetchContent_Declare(
  nlohmann_json
  GIT_REPOSITORY https://github.com/nlohmann/json
  GIT_TAG v3.11.3
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(nlohmann_json)

include("${REPO_ROOT}/packages/shared/shell.cmake")
add_library(openaxe_android SHARED jni_bridge.cpp platform_android.cpp)
openaxe_add_shell_sources(openaxe_android)
target_link_libraries(openaxe_android PRIVATE
  $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>
  nlohmann_json::nlohmann_json
  log)
