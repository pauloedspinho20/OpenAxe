package com.openaxe.android

import android.content.Context
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import org.json.JSONArray
import org.json.JSONObject

/**
 * Feeds Android's AudioManager properties and live device list into C++ AudioIO
 * (issue #562). AAudio cannot enumerate endpoints in C++, so Kotlin owns
 * enumeration and hot-plug notifications for USB interfaces, wired headsets,
 * Bluetooth, and the built-in mic/speaker.
 */
class AndroidAudioDevices(context: Context) {
    private val audioManager = context.getSystemService(AudioManager::class.java)

    private val callback = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(addedDevices: Array<out AudioDeviceInfo>?) {
            sync()
        }

        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
            sync()
        }
    }

    fun start() {
        syncProperties()
        sync()
        audioManager?.registerAudioDeviceCallback(callback, null)
    }

    fun stop() {
        audioManager?.unregisterAudioDeviceCallback(callback)
    }

    fun syncProperties() {
        val am = audioManager ?: return
        val nativeRate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
        val framesPerBuffer = am.getProperty(AudioManager.PROPERTY_OUTPUT_FRAMES_PER_BUFFER)?.toIntOrNull() ?: 0
        val supportsUnprocessed =
            am.getProperty(AudioManager.PROPERTY_SUPPORT_AUDIO_SOURCE_UNPROCESSED)
                ?.equals("true", ignoreCase = true) == true
        NativeBridge.setAudioProperties(nativeRate, framesPerBuffer, supportsUnprocessed)
    }

    fun sync() {
        val am = audioManager ?: return
        val nativeRate = am.getProperty(AudioManager.PROPERTY_OUTPUT_SAMPLE_RATE)?.toIntOrNull() ?: 48000
        val raw = am.getDevices(AudioManager.GET_DEVICES_INPUTS or AudioManager.GET_DEVICES_OUTPUTS)

        val entries = raw.mapNotNull { info -> toEntry(info, nativeRate) }
        val defaultInputId = entries.filter { it.isInput }.maxByOrNull { it.priority }?.id
        val defaultOutputId = entries.filter { it.isOutput }.maxByOrNull { it.priority }?.id

        val array = JSONArray()
        for (e in entries) {
            val isDef = (e.isInput && e.id == defaultInputId) || (e.isOutput && e.id == defaultOutputId)
            array.put(
                JSONObject()
                    .put("id", e.id)
                    .put("name", e.name)
                    .put("isInput", e.isInput)
                    .put("isOutput", e.isOutput)
                    .put("isDefault", isDef)
                    .put("inputChannels", e.inputChannels)
                    .put("outputChannels", e.outputChannels)
                    .put("preferredSampleRate", e.preferredSampleRate),
            )
        }
        NativeBridge.setAudioDevices(array.toString().toByteArray(Charsets.UTF_8))
    }

    private data class Entry(
        val id: Int,
        val name: String,
        val isInput: Boolean,
        val isOutput: Boolean,
        val inputChannels: Int,
        val outputChannels: Int,
        val preferredSampleRate: Int,
        val priority: Int,
    )

    private fun toEntry(info: AudioDeviceInfo, nativeRate: Int): Entry? {
        val isInput = info.isSource
        val isOutput = info.isSink
        if (!isInput && !isOutput) return null

        val product = info.productName?.toString()?.trim().orEmpty()
        val (label, priority) = when (info.type) {
            AudioDeviceInfo.TYPE_USB_DEVICE,
            AudioDeviceInfo.TYPE_USB_HEADSET,
            AudioDeviceInfo.TYPE_USB_ACCESSORY,
            -> Pair(if (product.isNotEmpty()) "USB Audio — $product" else "USB Audio", 100)

            AudioDeviceInfo.TYPE_WIRED_HEADSET -> Pair("Wired Headset", 80)
            AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> Pair("Wired Headphones", 80)
            AudioDeviceInfo.TYPE_LINE_ANALOG,
            AudioDeviceInfo.TYPE_LINE_DIGITAL,
            -> Pair(if (product.isNotEmpty()) "Line — $product" else "Line Audio", 75)

            AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
            AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
            -> Pair(if (product.isNotEmpty()) "Bluetooth — $product" else "Bluetooth Audio", 50)

            AudioDeviceInfo.TYPE_HEARING_AID ->
                Pair(if (product.isNotEmpty()) "Bluetooth Hearing Aid — $product" else "Bluetooth Hearing Aid", 45)

            AudioDeviceInfo.TYPE_BUILTIN_MIC -> Pair("Built-in Microphone", 20)
            AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> Pair("Built-in Speaker", 20)

            else -> {
                val isBle = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && (
                    info.type == AudioDeviceInfo.TYPE_BLE_HEADSET ||
                        info.type == AudioDeviceInfo.TYPE_BLE_SPEAKER
                    )
                if (isBle) {
                    Pair(if (product.isNotEmpty()) "Bluetooth LE — $product" else "Bluetooth LE Audio", 50)
                } else {
                    return null
                }
            }
        }

        val maxCh = info.channelCounts.maxOrNull() ?: if (isInput) 1 else 2
        // Built-in mic and wired headset mic only get Android's FastCapture path
        // (AUDIO_INPUT_FLAG_FAST) in mono (1ch); requesting 2ch forces AudioFlinger
        // onto the slow 60 ms normal-capture path, starving the 5.3 ms FastPlayback
        // duplex ring buffer and causing periodic cracks (issue #562).
        val inputCh = when {
            !isInput -> 0
            info.type == AudioDeviceInfo.TYPE_BUILTIN_MIC ||
                info.type == AudioDeviceInfo.TYPE_WIRED_HEADSET -> 1
            else -> maxCh
        }
        val rate = info.sampleRates.let { rates ->
            when {
                rates.isEmpty() -> nativeRate
                rates.contains(nativeRate) -> nativeRate
                rates.contains(48000) -> 48000
                else -> rates.maxOrNull() ?: nativeRate
            }
        }

        return Entry(
            id = info.id,
            name = label,
            isInput = isInput,
            isOutput = isOutput,
            inputChannels = inputCh,
            outputChannels = if (isOutput) maxCh else 0,
            preferredSampleRate = rate,
            priority = priority,
        )
    }
}
