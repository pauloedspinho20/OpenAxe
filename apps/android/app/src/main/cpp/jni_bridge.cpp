// The functions NativeBridge.kt declares. Strings in and out, nothing else: the
// audio thread belongs to miniaudio and never touches JNI.
#include <jni.h>

#include <cstdlib>
#include <exception>
#include <mutex>
#include <string>
#include <vector>

#include <nlohmann/json.hpp>

#include "audio.h"
#include "methods.h"
#include "platform.h"

namespace openaxe_desktop {
std::string AndroidMidiAddPort(uint64_t handle, const std::string& name);
void AndroidMidiRemovePort(uint64_t handle, const std::string& name);
void AndroidMidiOnPacket(const std::string& port_id, const uint8_t* data, size_t count);
}  // namespace openaxe_desktop

namespace {

using openaxe_desktop::BridgeMethods;
using openaxe_desktop::StudioBridge;

// One for the whole process, so the rig survives a new activity. Never deleted:
// Android ends an app by killing its process.
StudioBridge& Bridge() {
  static StudioBridge* bridge = new StudioBridge;
  return *bridge;
}

std::string FromString(JNIEnv* env, jstring value) {
  if (value == nullptr) return {};
  const char* chars = env->GetStringUTFChars(value, nullptr);
  if (chars == nullptr) return {};
  std::string result(chars);
  env->ReleaseStringUTFChars(value, chars);
  return result;
}

}  // namespace

extern "C" JNIEXPORT void JNICALL
Java_com_openaxe_android_NativeBridge_setDirs(JNIEnv* env, jobject, jstring files, jstring cache) {
  // Android sets neither; the shared storage code looks for its folder here.
  // Once per process: a new activity calls this again while the bridge's threads
  // may be in getenv, and setenv is not safe against that.
  static std::once_flag once;
  std::call_once(once, [&] {
    const std::string home = FromString(env, files);
    setenv("HOME", home.c_str(), 1);
    setenv("XDG_DATA_HOME", home.c_str(), 1);
    setenv("TMPDIR", FromString(env, cache).c_str(), 1);
  });
}

extern "C" JNIEXPORT jobjectArray JNICALL
Java_com_openaxe_android_NativeBridge_methodNames(JNIEnv* env, jobject) {
  const auto& methods = BridgeMethods();
  jobjectArray names = env->NewObjectArray(static_cast<jsize>(methods.size()),
                                           env->FindClass("java/lang/String"), nullptr);
  if (names == nullptr) return nullptr;
  for (size_t i = 0; i < methods.size(); ++i) {
    jstring name = env->NewStringUTF(methods[i].name);
    env->SetObjectArrayElement(names, static_cast<jsize>(i), name);
    env->DeleteLocalRef(name);
  }
  return names;
}

extern "C" JNIEXPORT jbyteArray JNICALL
Java_com_openaxe_android_NativeBridge_call(JNIEnv* env, jobject, jstring method, jbyteArray args) {
  if (args == nullptr) return nullptr;
  std::string request(static_cast<size_t>(env->GetArrayLength(args)), '\0');
  env->GetByteArrayRegion(args, 0, static_cast<jsize>(request.size()),
                          reinterpret_cast<jbyte*>(request.data()));
  std::string result;
  try {
    result = openaxe_desktop::Dispatch(Bridge(), FromString(env, method), request);
  } catch (const std::exception& e) {
    // A C++ exception must not cross into the JVM.
    openaxe_desktop::WriteLog(std::string("bridge call failed: ") + e.what());
    result = R"({"ok":false,"error":"internal error"})";
  } catch (...) {
    openaxe_desktop::WriteLog("bridge call failed: unknown exception");
    result = R"({"ok":false,"error":"internal error"})";
  }
  jbyteArray bytes = env->NewByteArray(static_cast<jsize>(result.size()));
  if (bytes == nullptr) return nullptr;
  env->SetByteArrayRegion(bytes, 0, static_cast<jsize>(result.size()),
                          reinterpret_cast<const jbyte*>(result.data()));
  return bytes;
}

extern "C" JNIEXPORT void JNICALL
Java_com_openaxe_android_NativeBridge_setAudioProperties(JNIEnv*, jobject, jint native_sample_rate,
                                                         jint frames_per_buffer,
                                                         jboolean supports_unprocessed) {
  openaxe_desktop::AndroidAudioProperties props;
  props.native_sample_rate = native_sample_rate > 0 ? static_cast<unsigned int>(native_sample_rate) : 0;
  props.frames_per_buffer = frames_per_buffer > 0 ? static_cast<unsigned int>(frames_per_buffer) : 0;
  props.supports_unprocessed = (supports_unprocessed == JNI_TRUE);
  openaxe_desktop::SetAndroidAudioProperties(props);
}

extern "C" JNIEXPORT void JNICALL
Java_com_openaxe_android_NativeBridge_setAudioDevices(JNIEnv* env, jobject, jbyteArray json_bytes) {
  if (json_bytes == nullptr) return;
  std::string raw(static_cast<size_t>(env->GetArrayLength(json_bytes)), '\0');
  env->GetByteArrayRegion(json_bytes, 0, static_cast<jsize>(raw.size()),
                          reinterpret_cast<jbyte*>(raw.data()));
  try {
    const auto arr = nlohmann::json::parse(raw);
    if (!arr.is_array()) return;
    std::vector<openaxe_desktop::AndroidAudioDevice> devices;
    devices.reserve(arr.size());
    for (const auto& item : arr) {
      if (!item.is_object()) continue;
      openaxe_desktop::AndroidAudioDevice d;
      d.android_id = item.value("id", 0);
      d.name = item.value("name", "");
      d.is_input = item.value("isInput", false);
      d.is_output = item.value("isOutput", false);
      d.is_default = item.value("isDefault", false);
      d.input_channels = item.value("inputChannels", 0);
      d.output_channels = item.value("outputChannels", 0);
      d.preferred_sample_rate = item.value("preferredSampleRate", 48000u);
      if (!d.name.empty()) devices.push_back(std::move(d));
    }
    openaxe_desktop::SetAndroidAudioDevices(std::move(devices));
  } catch (const std::exception& e) {
    openaxe_desktop::WriteLog(std::string("setAudioDevices failed: ") + e.what());
  } catch (...) {
    openaxe_desktop::WriteLog("setAudioDevices failed: unknown exception");
  }
}

extern "C" JNIEXPORT jstring JNICALL
Java_com_openaxe_android_NativeBridge_midiPortAdded(JNIEnv* env, jobject, jlong handle,
                                                    jstring name) {
  // Ensure StudioBridge (and its MidiRouter) exists before registering a port.
  (void)Bridge();
  const std::string id =
      openaxe_desktop::AndroidMidiAddPort(static_cast<uint64_t>(handle), FromString(env, name));
  return env->NewStringUTF(id.c_str());
}

extern "C" JNIEXPORT void JNICALL
Java_com_openaxe_android_NativeBridge_midiPortRemoved(JNIEnv* env, jobject, jlong handle,
                                                      jstring name) {
  openaxe_desktop::AndroidMidiRemovePort(static_cast<uint64_t>(handle), FromString(env, name));
}

extern "C" JNIEXPORT void JNICALL
Java_com_openaxe_android_NativeBridge_midiMessage(JNIEnv* env, jobject, jstring port_id,
                                                  jbyteArray data, jint offset, jint count) {
  if (data == nullptr || count <= 0 || offset < 0) return;
  const jsize total = env->GetArrayLength(data);
  if (offset > total || count > total - offset) return;
  std::vector<uint8_t> buf(static_cast<size_t>(count));
  env->GetByteArrayRegion(data, offset, count, reinterpret_cast<jbyte*>(buf.data()));
  openaxe_desktop::AndroidMidiOnPacket(FromString(env, port_id), buf.data(), buf.size());
}
