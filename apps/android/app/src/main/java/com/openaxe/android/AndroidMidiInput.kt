package com.openaxe.android

import android.content.Context
import android.media.midi.MidiDevice
import android.media.midi.MidiDeviceInfo
import android.media.midi.MidiManager
import android.media.midi.MidiOutputPort
import android.media.midi.MidiReceiver
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import java.util.concurrent.ConcurrentHashMap

/**
 * USB and Bluetooth LE MIDI input via Android's [MidiManager] (issue #564).
 *
 * Feeds the shared C++ [MidiRouter] through [NativeBridge], which automatically
 * routes notes to synth blocks, footswitches to the Looper, and events to the
 * web UI's MIDI learn / mappings / tabs / visuals layer.
 */
class AndroidMidiInput(context: Context) {
    private val midiManager = context.getSystemService(MidiManager::class.java)
    private var handlerThread: HandlerThread? = null
    private var handler: Handler? = null

    private data class OpenPort(
        val handle: Long,
        val name: String,
        val port: MidiOutputPort,
        val receiver: MidiReceiver,
    )

    private data class OpenDevice(
        val device: MidiDevice,
        val ports: MutableList<OpenPort> = mutableListOf(),
    )

    private val openDevices = ConcurrentHashMap<Int, OpenDevice>()

    private val deviceCallback = object : MidiManager.DeviceCallback() {
        override fun onDeviceAdded(device: MidiDeviceInfo) {
            openDeviceIfInput(device)
        }

        override fun onDeviceRemoved(device: MidiDeviceInfo) {
            closeDevice(device.id)
        }
    }

    fun start() {
        val mm = midiManager ?: return
        if (handlerThread != null) return
        val thread = HandlerThread("openaxe-midi").also { it.start() }
        val h = Handler(thread.looper)
        handlerThread = thread
        handler = h

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            mm.registerDeviceCallback(
                MidiManager.TRANSPORT_MIDI_BYTE_STREAM,
                { r -> h.post(r) },
                deviceCallback,
            )
            for (info in mm.getDevicesForTransport(MidiManager.TRANSPORT_MIDI_BYTE_STREAM)) {
                openDeviceIfInput(info)
            }
        } else {
            @Suppress("DEPRECATION")
            mm.registerDeviceCallback(deviceCallback, h)
            @Suppress("DEPRECATION")
            for (info in mm.devices) {
                openDeviceIfInput(info)
            }
        }
    }

    fun stop() {
        val mm = midiManager
        if (mm != null) {
            try {
                mm.unregisterDeviceCallback(deviceCallback)
            } catch (_: Exception) {
            }
        }
        for (id in openDevices.keys.toList()) {
            closeDevice(id)
        }
        handlerThread?.quitSafely()
        handlerThread = null
        handler = null
    }

    private fun openDeviceIfInput(info: MidiDeviceInfo) {
        // In Android's MidiManager terminology, a controller's OUTPUT port sends
        // MIDI bytes *into* our app.
        if (info.outputPortCount <= 0) return
        if (openDevices.containsKey(info.id)) return
        val mm = midiManager ?: return
        val h = handler ?: return

        val baseName = deviceLabel(info)
        mm.openDevice(
            info,
            { device ->
                if (device == null) return@openDevice
                if (handlerThread == null) {
                    try {
                        device.close()
                    } catch (_: Exception) {
                    }
                    return@openDevice
                }

                val entry = OpenDevice(device)
                val portInfos = info.ports.filter { it.type == MidiDeviceInfo.PortInfo.TYPE_OUTPUT }
                for (pInfo in portInfos) {
                    val outPort = device.openOutputPort(pInfo.portNumber) ?: continue
                    val portName = pInfo.name?.trim().orEmpty()
                    val label = if (portInfos.size > 1 && portName.isNotEmpty()) {
                        "$baseName — $portName"
                    } else {
                        baseName
                    }
                    val handle = (info.id.toLong() shl 16) or (pInfo.portNumber.toLong() and 0xFFFFL)
                    val portId = NativeBridge.midiPortAdded(handle, label)
                    if (portId.isEmpty()) {
                        try {
                            outPort.close()
                        } catch (_: Exception) {
                        }
                        continue
                    }
                    val receiver = object : MidiReceiver() {
                        override fun onSend(msg: ByteArray?, offset: Int, count: Int, timestamp: Long) {
                            if (msg != null && count > 0) {
                                NativeBridge.midiMessage(portId, msg, offset, count)
                            }
                        }
                    }
                    outPort.connect(receiver)
                    entry.ports.add(OpenPort(handle, label, outPort, receiver))
                }

                if (entry.ports.isEmpty()) {
                    try {
                        device.close()
                    } catch (_: Exception) {
                    }
                    return@openDevice
                }
                openDevices[info.id] = entry
            },
            h,
        )
    }

    private fun closeDevice(deviceId: Int) {
        val entry = openDevices.remove(deviceId) ?: return
        for (p in entry.ports) {
            try {
                p.port.disconnect(p.receiver)
            } catch (_: Exception) {
            }
            try {
                p.port.close()
            } catch (_: Exception) {
            }
            NativeBridge.midiPortRemoved(p.handle, p.name)
        }
        try {
            entry.device.close()
        } catch (_: Exception) {
        }
    }

    private fun deviceLabel(info: MidiDeviceInfo): String {
        val props = info.properties
        val name = props.getString(MidiDeviceInfo.PROPERTY_NAME)?.trim().orEmpty()
        if (name.isNotEmpty()) return name
        val product = props.getString(MidiDeviceInfo.PROPERTY_PRODUCT)?.trim().orEmpty()
        val mfg = props.getString(MidiDeviceInfo.PROPERTY_MANUFACTURER)?.trim().orEmpty()
        return when {
            mfg.isNotEmpty() && product.isNotEmpty() -> "$mfg $product"
            product.isNotEmpty() -> product
            mfg.isNotEmpty() -> mfg
            else -> "MIDI Device ${info.id}"
        }
    }
}
