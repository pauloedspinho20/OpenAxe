import type { ComponentPropsWithRef, CSSProperties } from 'react'
import { BlockIcon, DotsHorizontalIcon, Led } from '@openaxe/ui'
import type { BlockKind } from '../../../engine/blocks/Block'
import { MIXER_INPUT_COUNT } from '../../../engine/blocks/MixerBlock'
import { blockColorVar } from '../blockColors'
import { JackDisconnect } from '../JackDisconnect/JackDisconnect'
import { jackElementId } from '../jackId'
import styles from './BlockCard.module.css'

/** Input jacks to draw. Send/Return relays (issue #274) show a single side: Send has an input jack (its output is the implicit hop to its Returns), Return has an output jack only. */
function portCount(kind: BlockKind): number {
  if (kind === 'return') return 0
  return kind === 'mixer' ? MIXER_INPUT_COUNT : 1
}

function outputPortCount(kind: BlockKind): number {
  // A send routes implicitly into its returns, so it draws no output jack.
  // Every other kind has exactly one - the splitter was the only multi-output
  // kind and it is gone.
  if (kind === 'send') return 0
  return 1
}

/** Whether a kind can be switched off, and so has a light. */
export const blockHasBypass = (kind: BlockKind): boolean =>
  !['mixer', 'send', 'return'].includes(kind)

export interface BlockFaceProps extends Omit<ComponentPropsWithRef<'div'>, 'title' | 'className'> {
  blockId: string
  kind: BlockKind
  label: string
  /** The channel's letter, when the block has more than one. */
  channel?: string | null
  bypassed?: boolean
  selected?: boolean
  /** The phone grid's flat card: icon and name on the left, the on/off light on the right. */
  compact?: boolean
  dragged?: boolean
  /** Making way for a block held over it. */
  yielding?: boolean
  dimmed?: boolean
  /** Whether something can be dropped or connected here. */
  outline?: 'valid' | 'invalid' | undefined
  armedJackId?: string | null | undefined
  /** Part of a drawing of a rig: the light and jacks show their state and can't be used. */
  preview?: boolean
  /** Left out, there is no on/off button. */
  onToggleBypass?: (() => void) | undefined
  /** Left out, there is no menu button. */
  onOpenMenu?: (() => void) | undefined
  isInputOccupied?: ((port: number) => boolean) | undefined
  onDisconnectInput?: ((port: number) => void) | undefined
}

/**
 * How a block looks: icon, colour, name, channel letter, on/off light and jacks. It takes
 * everything from its props, so the grid's BlockCard and the AI rig builder's preview
 * draw the same block. Behaviour comes in through the handlers.
 */
export function BlockFace({
  blockId,
  kind,
  label,
  channel = null,
  bypassed = false,
  selected = false,
  compact = false,
  dragged = false,
  yielding = false,
  dimmed = false,
  outline,
  armedJackId,
  preview = false,
  onToggleBypass,
  onOpenMenu,
  isInputOccupied,
  onDisconnectInput,
  style,
  children,
  ...rest
}: BlockFaceProps) {
  const hasBypass = blockHasBypass(kind)
  const className = [
    styles.card,
    compact ? styles.compact : '',
    selected ? styles.cardSelected : '',
    bypassed ? styles.bypassed : '',
    outline === 'valid' ? styles.outlineValid : '',
    outline === 'invalid' ? styles.outlineInvalid : '',
    dimmed ? styles.dimmed : '',
    dragged ? styles.dragged : '',
    yielding ? styles.yielding : '',
    preview ? styles.preview : '',
  ]
    .filter(Boolean)
    .join(' ')

  return (
    <div
      {...rest}
      data-block-id={blockId}
      className={className}
      style={{ ...style, '--block-color': blockColorVar(kind) } as CSSProperties}
      title={label}
    >
      {compact ? (
        <>
          <span className={styles.compactName}>
            <BlockIcon kind={kind} size={20} className={styles.blockIcon} />
            <span className={styles.blockLabel}>{label}</span>
          </span>
          {/* Phone browsers snap a tap to the nearest thing with a click handler, which
              without this one is the on/off button, even from well outside it. */}
          <span className={styles.compactOpen} onClick={() => {}} aria-hidden="true" />
          {channel && (
            <span className={styles.compactChannel} title={`Channel ${channel}`} aria-hidden="true">
              {channel}
            </span>
          )}
          {hasBypass &&
            (preview ? (
              <span className={styles.compactPower} aria-hidden="true">
                <span className={styles.compactLight}>
                  <Led on={!bypassed} />
                </span>
              </span>
            ) : (
              onToggleBypass && (
                <button
                  type="button"
                  className={styles.compactPower}
                  onClick={onToggleBypass}
                  aria-pressed={!bypassed}
                  aria-label={bypassed ? `Enable ${label}` : `Bypass ${label}`}
                >
                  <span className={styles.compactLight}>
                    <Led on={!bypassed} />
                  </span>
                </button>
              )
            ))}
        </>
      ) : (
        <>
          <div className={styles.header}>
            <div className={styles.headerActions}>
              {!hasBypass ? (
                <div />
              ) : onToggleBypass ? (
                <button
                  type="button"
                  className={`${styles.bypassBtn} ${bypassed ? '' : styles.bypassBtnOn}`}
                  onClick={onToggleBypass}
                  title={bypassed ? 'Bypassed - click to enable' : 'Click to bypass'}
                  aria-label={bypassed ? `Enable ${label}` : `Bypass ${label}`}
                >
                  ●
                </button>
              ) : (
                <span
                  className={`${styles.bypassBtn} ${bypassed ? '' : styles.bypassBtnOn}`}
                  aria-hidden="true"
                >
                  ●
                </span>
              )}

              {channel && (
                <span className={styles.channel} title={`Channel ${channel}`} aria-hidden="true">
                  {channel}
                </span>
              )}

              {onOpenMenu ? (
                <button
                  type="button"
                  className={styles.menuBtn}
                  onClick={(e) => {
                    e.stopPropagation()
                    onOpenMenu()
                  }}
                  aria-label={`Actions for ${label}`}
                  title="More actions — move, remove, disconnect"
                >
                  <DotsHorizontalIcon />
                </button>
              ) : (
                // Keeps the channel letter in the middle.
                <span className={styles.menuBtn} aria-hidden="true" />
              )}
            </div>
          </div>

          {!bypassed ? (
            <div className={styles.blockIconWrapper}>
              <BlockIcon kind={kind} size={32} className={styles.blockIcon} />
            </div>
          ) : (
            <div className={styles.blockBypassedLine} />
          )}

          <span className={styles.blockLabel}>{label}</span>
        </>
      )}

      <div className={styles.jacks}>
        <div className={styles.jacksIn}>
          {Array.from({ length: portCount(kind) }, (_, port) => {
            const occupied = isInputOccupied?.(port) ?? false
            const jackId = jackElementId(blockId, 'in', port)
            return (
              <span key={port} className={styles.jackWrap}>
                <div
                  className={`${styles.jack} ${armedJackId === jackId ? styles.jackArmed : ''}`}
                  data-jack-id={jackId}
                  data-jack-side="in"
                  title={
                    preview
                      ? undefined
                      : occupied
                        ? 'Tap to rewire (or drag) — or click badge to disconnect'
                        : kind === 'mixer'
                          ? `Input ${port + 1}`
                          : 'Input'
                  }
                />
                {occupied && !compact && onDisconnectInput && (
                  <JackDisconnect
                    label={`Disconnect input ${port + 1}`}
                    onDisconnect={() => onDisconnectInput(port)}
                  />
                )}
              </span>
            )
          })}
        </div>
        <div className={styles.jacksOut}>
          {Array.from({ length: outputPortCount(kind) }, (_, port) => {
            const jackId = jackElementId(blockId, 'out', port)
            return (
              <span key={port} className={styles.jackWrap}>
                <div
                  className={`${styles.jack} ${armedJackId === jackId ? styles.jackArmed : ''}`}
                  data-jack-id={jackId}
                  data-jack-side="out"
                  title={preview ? undefined : 'Output — tap then tap input, or drag'}
                />
              </span>
            )
          })}
        </div>
      </div>
      {children}
    </div>
  )
}
