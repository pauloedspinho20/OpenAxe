package com.openaxe.android

/** The C++ engine and bridge (src/main/cpp/jni_bridge.cpp). Strings only; audio never comes through here. */
object NativeBridge {
    init {
        System.loadLibrary("openaxe_android")
    }

    /** Sets where the C++ side keeps its files. Call once, before [call]. */
    external fun setDirs(filesDir: String, cacheDir: String)

    /** Every bridge method, such as "openAxe.addBlock". */
    external fun methodNames(): Array<String>

    /**
     * Calls a method with a JSON array of arguments and returns its JSON result.
     * Both are UTF-8 bytes: JNI's own strings encode emoji differently. Blocks
     * until the method is done, so never call it on the main thread.
     */
    external fun call(method: String, args: ByteArray): ByteArray

    /** Supplies AudioManager's native rate, burst size, and UNPROCESSED support to AAudio (#562). */
    external fun setAudioProperties(
        nativeSampleRate: Int,
        framesPerBuffer: Int,
        supportsUnprocessed: Boolean,
    )

    /** Pushes the current AudioManager.getDevices() table into the C++ AudioIO layer (#562). */
    external fun setAudioDevices(devicesJson: ByteArray)
}
