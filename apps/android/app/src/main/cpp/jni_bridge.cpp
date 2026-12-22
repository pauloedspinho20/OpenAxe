// The functions NativeBridge.kt declares. Strings in and out, nothing else: the
// audio thread belongs to miniaudio and never touches JNI.
#include <jni.h>

#include <cstdlib>
#include <exception>
#include <string>

#include "methods.h"
#include "platform.h"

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
  const std::string home = FromString(env, files);
  setenv("HOME", home.c_str(), 1);
  setenv("XDG_DATA_HOME", home.c_str(), 1);
  setenv("TMPDIR", FromString(env, cache).c_str(), 1);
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
  }
  jbyteArray bytes = env->NewByteArray(static_cast<jsize>(result.size()));
  if (bytes == nullptr) return nullptr;
  env->SetByteArrayRegion(bytes, 0, static_cast<jsize>(result.size()),
                          reinterpret_cast<const jbyte*>(result.data()));
  return bytes;
}
