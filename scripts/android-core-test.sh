#!/usr/bin/env bash
# Builds packages/core with the Android NDK and runs its CTest suite on a
# connected phone or emulator through adb (issue #559).
#
#   scripts/android-core-test.sh                 build, run every test
#   scripts/android-core-test.sh nam_amp api_    only tests whose name matches one of these
#   scripts/android-core-test.sh --bench         build, run the NAM CPU benchmark
#   scripts/android-core-test.sh --build-only    build, no device needed
#
# ABI=x86_64 picks another ABI (default: the device's, or arm64-v8a with none).
# ANDROID_NDK_HOME or ANDROID_HOME locates the NDK; Homebrew's SDK is found
# without either. ANDROID_SERIAL picks a device when several are connected.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
core="$repo_root/packages/core"
remote=/data/local/tmp/openaxe-core-test # also in packages/core/tests/CMakeLists.txt

mode=test
filters=()
for arg in "$@"; do
  case "$arg" in
    --bench) mode=bench ;;
    --build-only) mode=build ;;
    -*) echo "error: unknown option $arg" >&2; exit 2 ;;
    *) filters+=("$arg") ;;
  esac
done

sdk="${ANDROID_HOME:-}"
if [[ -z "$sdk" ]]; then
  for dir in "$HOME/Library/Android/sdk" "$HOME/Android/Sdk" /opt/homebrew/share/android-commandlinetools; do
    if [[ -d "$dir/ndk" ]]; then sdk="$dir"; break; fi
  done
fi
ndk="${ANDROID_NDK_HOME:-}"
if [[ -z "$ndk" && -d "$sdk/ndk" ]]; then
  ndk="$sdk/ndk/$(ls "$sdk/ndk" | sort -V | tail -1)"
fi
if [[ ! -f "$ndk/build/cmake/android.toolchain.cmake" ]]; then
  echo "error: Android NDK not found - set ANDROID_NDK_HOME" >&2
  exit 1
fi

adb="$(command -v adb || echo "$sdk/platform-tools/adb")"
if [[ "$mode" != build ]]; then
  if ! "$adb" get-state >/dev/null 2>&1; then
    echo "error: no single authorized device - check '$adb devices'" >&2
    exit 1
  fi
  abi="${ABI:-$("$adb" shell getprop ro.product.cpu.abi </dev/null | tr -d '\r')}"
else
  abi="${ABI:-arm64-v8a}"
fi

build="$core/build/android-$abi"
cmake -S "$core" -B "$build" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" \
  -DANDROID_ABI="$abi" -DANDROID_PLATFORM=android-29 -DANDROID_STL=c++_static \
  -DCMAKE_BUILD_TYPE=Release -DOPENAXE_BUILD_TESTS=ON \
  -DCMAKE_EXE_LINKER_FLAGS="-s"
cmake --build "$build" -j "${JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
if [[ "$mode" == build ]]; then exit 0; fi

trap '"$adb" shell "rm -rf $remote" </dev/null >/dev/null 2>&1 || true' EXIT
"$adb" shell "rm -rf $remote && mkdir -p $remote/data $remote/tmp" </dev/null
"$adb" push "$core/third_party/nam-core/example_models" "$core/tests/golden" "$core/tests/data" \
  "$core/param_schema.json" "$remote/data/" >/dev/null

if [[ "$mode" == bench ]]; then
  "$adb" push "$build/tests/nam_bench" "$remote/" >/dev/null
  "$adb" shell "getprop ro.product.model; getprop ro.soc.model; getprop ro.build.version.release" </dev/null
  "$adb" shell "$remote/nam_bench $remote/data/example_models" </dev/null
  exit 0
fi

# "name<TAB>executable args" for every test CTest knows about.
tests="$(ctest --test-dir "$build" --show-only=json-v1 | node -e '
  const filters = process.argv.slice(1)
  const { tests } = JSON.parse(require("fs").readFileSync(0, "utf8"))
  for (const { name, command } of tests) {
    if (filters.length && !filters.some((f) => name.includes(f))) continue
    if (!command) throw new Error(`${name} is not built`)
    const [exe, ...args] = command
    console.log([name, [require("path").basename(exe), ...args].join(" ")].join("\t"))
  }' ${filters[@]+"${filters[@]}"})"
if [[ -z "$tests" ]]; then echo "error: no test matches" >&2; exit 1; fi

executables=()
while read -r exe; do executables+=("$build/tests/$exe"); done \
  < <(cut -f2 <<<"$tests" | cut -d' ' -f1 | sort -u)
"$adb" push "${executables[@]}" "$remote/" >/dev/null

passed=0
failed=()
while IFS=$'\t' read -r name command; do
  start=$SECONDS
  if output="$("$adb" shell "cd $remote && TMPDIR=$remote/tmp timeout 300 ./$command" </dev/null 2>&1)"; then
    passed=$((passed + 1))
    echo "pass  $name ($((SECONDS - start)) s)"
  else
    failed+=("$name")
    echo "FAIL  $name ($((SECONDS - start)) s)"
    tail -20 <<<"$output" | sed 's/^/      /'
  fi
done <<<"$tests"

echo "$passed passed, ${#failed[@]} failed on $abi"
if ((${#failed[@]})); then printf '  %s\n' "${failed[@]}"; exit 1; fi
