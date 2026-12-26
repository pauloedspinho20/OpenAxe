cmake_minimum_required(VERSION 3.24)

# The shared shell code on its own (issue #560): no webview, no desktop headers,
# only the C++ core and nlohmann/json. Shells don't use this file, they include
# shell.cmake. It builds the tests, and shows that a new platform can compile
# the layer before it has an app.
project(openaxe_shared LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_subdirectory(../core core)

include(FetchContent)
set(JSON_BuildTests OFF CACHE BOOL "" FORCE)
# Same pin as apps/desktop and packages/vst3.
FetchContent_Declare(
  nlohmann_json
  GIT_REPOSITORY https://github.com/nlohmann/json
  GIT_TAG v3.11.3
  GIT_SHALLOW TRUE
)
FetchContent_MakeAvailable(nlohmann_json)

include(shell.cmake)
add_library(openaxe_shell_test_lib STATIC tests/platform_stub.cpp)
openaxe_add_shell_sources(openaxe_shell_test_lib)
target_link_libraries(openaxe_shell_test_lib PUBLIC
  $<LINK_LIBRARY:WHOLE_ARCHIVE,openaxe_core>
  nlohmann_json::nlohmann_json)

enable_testing()
add_executable(dispatch_test tests/dispatch_test.cpp)
target_link_libraries(dispatch_test PRIVATE openaxe_shell_test_lib)
target_compile_definitions(dispatch_test PRIVATE
  NAM_CORE_EXAMPLE_MODELS_DIR="${CMAKE_CURRENT_SOURCE_DIR}/../core/third_party/nam-core/example_models")
add_test(NAME shared_dispatch COMMAND dispatch_test)
