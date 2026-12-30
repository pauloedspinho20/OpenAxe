import { ButtonGroup } from '@openaxe/ui'
import { useAiRigStore } from '../../../ai/aiStore'
import { CHANNEL_LETTERS } from '../../../ai/blueprint'
import { isMissing, type CompiledBlockResolution } from '../../../ai/blueprintToPreset'
import { scenesText } from '../../grid/ChannelSelector/channelText'
import styles from './AiRigDialog.module.css'

export interface ChannelPickerProps {
  /** The block's captures, one for each channel it uses. */
  captures: readonly CompiledBlockResolution[]
  /** The one the scene is on. */
  current: CompiledBlockResolution
  /** The scene shown, from 0. */
  scene: number
  sceneCount: number
}

/** Which of its channels, each with a capture of its own, a block uses in the scene shown. */
export function ChannelPicker({ captures, current, scene, sceneCount }: ChannelPickerProps) {
  const setSceneChannel = useAiRigStore((s) => s.setSceneChannel)
  return (
    <div className={styles.channels}>
      <ButtonGroup
        mode="radiogroup"
        label={`Channel in scene ${scene + 1}`}
        value={current.channel}
        onChange={(letter) => setSceneChannel(current.blockId, letter, scene)}
        items={CHANNEL_LETTERS.map((letter) => {
          const capture = captures.find((c) => c.channel === letter)
          const missing = capture !== undefined && isMissing(capture)
          const what = capture
            ? [
                capture.match.source === 'local' ? capture.match.name : capture.match.query,
                scenesText(capture.scenes, sceneCount),
                missing && 'needs a capture',
              ]
                .filter(Boolean)
                .join(', ')
            : `empty, starts as a copy of ${current.channel}`
          return {
            value: letter,
            label: letter,
            badge: missing ? '!' : undefined,
            className: capture ? undefined : styles.emptyChannel,
            ariaLabel: `Channel ${letter}, ${what}`,
            title: what,
          }
        })}
      />
      <p className={styles.text}>
        {captures.length > 1
          ? `Channel ${current.channel}: ${scenesText(current.scenes, sceneCount)}`
          : sceneCount > 1
            ? 'Choose another channel to use a different capture in this scene.'
            : 'Each channel can hold a different capture.'}
      </p>
    </div>
  )
}
