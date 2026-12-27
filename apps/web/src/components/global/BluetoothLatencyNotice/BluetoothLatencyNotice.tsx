import { bluetoothOutputLabel } from '@/audio/bluetoothWarning'
import { useIOStore } from '@/state/ioStore'
import styles from '../MicFeedbackNotice/MicFeedbackNotice.module.css'

/**
 * Warns when the selected output is Bluetooth (issue #562): Bluetooth output
 * adds ~150 ms or more of latency, which makes real-time guitar monitoring feel
 * delayed. Recommends a USB audio interface or wired headphones instead.
 */
export function BluetoothLatencyNotice() {
  const label = useIOStore(bluetoothOutputLabel)
  if (label === null) return null

  return (
    <div className={styles.notice} role="status">
      <p className={styles.text}>
        Bluetooth audio ({label}) adds ~150 ms or more of latency. Use a USB audio interface or
        wired headphones for low-latency playing.
      </p>
    </div>
  )
}
