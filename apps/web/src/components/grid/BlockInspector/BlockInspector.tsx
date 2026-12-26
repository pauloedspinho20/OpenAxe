import { ChannelSelector } from '../ChannelSelector/ChannelSelector'
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  BlockIcon,
  BottomSheet,
  DotsHorizontalIcon,
  HardwareButton,
  MixerIcon,
  Panel,
  PowerIcon,
  type BottomSheetDetent,
} from '@openaxe/ui'
import { useIsMobile } from '../../../hooks/useViewport'
import { useGraphStore } from '../../../state/graphStore'
import { useSelection } from '../../../state/selection'
import { bumpAfterLoad, useEngineVersion } from '../../../state/engineVersion'
import { useTone3000Library } from '../../../tone3000/library'
import { newLocalAssetId, saveLocalAsset } from '../../../tone3000/localImport'
import { useSettingsStore } from '../../../state/settingsStore'
import {
  assertIrBytes,
  assertIrFile,
  assertModelFile,
  assertModelText,
} from '../../../engine/assetLimits'
import type { GraphRig } from '../../../engine/GraphRig'
import { NAM_MODEL_KINDS } from '../../../engine/blocks/blockRegistry'
import type { AmpBlock } from '../../../engine/blocks/AmpBlock'
import type { CabBlock } from '../../../engine/blocks/CabBlock'
import { EffectParamsPanel } from '@/components/global/EffectParamsPanel/EffectParamsPanel'
import { LiveMeter } from '@/components/global/LiveMeter/LiveMeter'
import { onDemand } from '../../global/OnDemand/onDemand'
import { LiveBlockPresetBar } from '../BlockPresetBar/BlockPresetBar'
import {
  EFFECT_PARAM_SCHEMAS,
  GROUP_PANEL_KINDS,
  getParamSchema,
} from '../../../effects/paramSchema'
import { AddBlockMenu } from '../AddBlockMenu/AddBlockMenu'
import { openCatalogForNewBlock } from '../openCatalogForNewBlock'
import type { BlockKind } from '../../../engine/blocks/Block'
import { GRID_COLS, GRID_ROWS } from '../../../engine/gridConfig'
import { blockInstanceLabel } from '../blockOptions'
import { RelayLinkSelect } from '../RelayLinkSelect/RelayLinkSelect'
import { RelayHardwareControls } from '../RelayHardwareControls/RelayHardwareControls'
import { isRelayKind } from '../../../engine/blocks/relays'
import { LooperControls } from '../../looper/LooperControls'
import { ModelThumbnail } from './ModelThumbnail'
import styles from './BlockInspector.module.css'
import { useTone3000Browser } from '@/tone3000/browserStore'
import type { Gear } from '@/tone3000/types'
import { DynamicsMeter } from '@/components/global/DynamicsMeter/DynamicsMeter'

const NamModelDetails = onDemand('Model details', () =>
  import('../NamModelDetails/NamModelDetails').then((m) => m.NamModelDetails),
)
const EffectDetailsDialog = onDemand('Block details', () =>
  import('../EffectDetailsDialog/EffectDetailsDialog').then((m) => m.EffectDetailsDialog),
)

export interface BlockInspectorProps {
  rig: GraphRig | null
  context: AudioContext | null
  mobileOpen?: boolean
  onMobileClose?: () => void
  /** How much of the screen the sheet takes, so that the grid can stay in view above it. */
  onMobileDetentChange?: (detent: BottomSheetDetent) => void
  /** On phones, where cards have no ⋯ button of their own, the header has it. */
  onOpenMenu?: ((blockId: string) => void) | undefined
}

/** Anything with an optional bypass toggle - the 11 effect kinds and the 5 NAM model kinds have one. */
interface MaybeBypassable {
  setBypass?(bypassed: boolean): void
}

/**
 * The full editing surface for whichever block is selected in the grid -
 * asset loading (Amp/Cab), bypass, IN/OUT level meters, and every tunable
 * parameter. BlockCard itself only shows basic info (kind, a small bypass
 * dot, a one-line status); this is where the detail actually lives, so
 * cards stay small and legible at grid scale.
 */
export function BlockInspector({
  rig,
  context,
  mobileOpen = false,
  onMobileClose,
  onMobileDetentChange,
  onOpenMenu,
}: BlockInspectorProps) {
  // Re-render once async block creation finishes - see BlockCard for why.
  useEngineVersion((s) => s.version)
  useTone3000Library((s) => s.version)
  const libraryEntries = useTone3000Library((s) => s.entries)
  const selectedBlockId = useSelection((s) => s.selectedBlockId)
  const instance = useGraphStore(
    useShallow((s) => {
      const b = selectedBlockId ? s.blocks.find((x) => x.id === selectedBlockId) : undefined
      return b ? { id: b.id, kind: b.kind, bypass: b.bypass } : null
    }),
  )
  // A string selector so knob drags elsewhere never re-render the inspector.
  const instanceLabel = useGraphStore((s) => {
    const b = selectedBlockId ? s.blocks.find((x) => x.id === selectedBlockId) : undefined
    return b ? blockInstanceLabel(b, s.blocks) : ''
  })
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [addOpen, setAddOpen] = useState(false)
  // Phase, mute and solo are set in the Mixer's dialog, so its button says when one
  // is on. Just the text, so knob moves don't re-render this.
  const mixerBadge = useGraphStore((s) => {
    const mixer = s.blocks.find((b) => b.id === instance?.id && b.kind === 'mixer')
    const on = (name: string) =>
      Object.entries(mixer?.params ?? {}).some(([k, v]) => k.endsWith(name) && Number(v) >= 0.5)
    return `${on('_invert') ? 'Ø' : ''}${on('_mute') ? 'M' : ''}${on('_solo') ? 'S' : ''}`
  })
  const [effectDetailsOpen, setEffectDetailsOpen] = useState(false)
  const openBrowser = useTone3000Browser((s) => s.openBrowser)
  const isMobile = useIsMobile()
  const [detent, setDetent] = useState<BottomSheetDetent>('half')

  const changeDetent = (next: BottomSheetDetent) => {
    setDetent(next)
    onMobileDetentChange?.(next)
  }

  const fileInputRef = useRef<HTMLInputElement>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  // The selected block can disappear (removed, or a preset load replaced
  // the whole graph) without anything telling the selection store - drop a
  // now-dangling selection rather than silently showing stale content.
  useEffect(() => {
    if (selectedBlockId && !instance) useSelection.getState().clear()
  }, [selectedBlockId, instance])

  useEffect(() => {
    if (instance?.id) {
      setDetailsOpen(false)
      setEffectDetailsOpen(false)
    }
  }, [instance?.id])

  // A selected block shows its Details button: have the dialog ready for it.
  const kind = instance?.kind
  useEffect(() => {
    if (!kind) return
    if (NAM_MODEL_KINDS.has(kind) || kind === 'cab') NamModelDetails.preload()
    else EffectDetailsDialog.preload()
  }, [kind])

  /** Places the new block in the first free cell (row-major), i.e. the top-left of an empty grid. */
  const addToFirstCell = (kind: BlockKind) => {
    setAddOpen(false)
    const blocks = useGraphStore.getState().blocks
    for (let row = 0; row < GRID_ROWS; row++) {
      for (let col = 0; col < GRID_COLS; col++) {
        if (blocks.some((b) => b.row === row && b.col === col)) continue
        const id = useGraphStore.getState().addBlock(kind, row, col)
        openCatalogForNewBlock(id, kind)
        return
      }
    }
  }

  if (!instance) {
    if (isMobile) return null
    return (
      <div data-tour="block-inspector">
        <Panel>
          {!!selectedBlockId ? (
            <p className={styles.empty}>
              Select a block in the grid to see its parameters and options.
            </p>
          ) : (
            <>
              <p className={styles.empty}>Add a block to start</p>
              <HardwareButton label="ADD BLOCK" onClick={() => setAddOpen(true)} fullWidth />
              <AddBlockMenu
                open={addOpen}
                onPick={addToFirstCell}
                onClose={() => setAddOpen(false)}
              />
            </>
          )}
        </Panel>
      </div>
    )
  }

  const block = rig?.getBlock(instance.id) ?? null
  const blockId = instance.id
  const bypassed = instance.bypass ?? false
  const isIr = instance.kind === 'cab'
  const schema = getParamSchema(instance.kind)
  const isRelay = isRelayKind(instance.kind)
  const label = instanceLabel
  const isAssetKind = NAM_MODEL_KINDS.has(instance.kind) || instance.kind === 'cab'
  const analyser = rig?.getBlockAnalyser(instance.id) ?? null
  // Post-input-trim tap for the IN meter - the same facade shape as the
  // output analyser above, fed by the core's per-block input peak. Optional
  // call: rig mocks in tests may only stub the output tap.
  const inputAnalyser = rig?.getBlockInputAnalyser?.(instance.id) ?? null
  const isNamCore = NAM_MODEL_KINDS.has(instance.kind)
  // The Synth's schema lives with the block kinds, but it has a details
  // dialog like any effect (#595): most of its controls live only there.
  // The Mixer's channel strips live there too (#644), and the Looper's saved loops (#717).
  const isMixer = instance.kind === 'mixer'
  const isEffectBlock =
    instance.kind in EFFECT_PARAM_SCHEMAS ||
    instance.kind === 'synth' ||
    instance.kind === 'looper' ||
    isMixer
  const effectDetailsLabel = isMixer
    ? 'Mixer Details'
    : instance.kind === 'looper'
      ? 'Looper Details'
      : 'Effect Details'
  const loaded = isNamCore
    ? ((block as AmpBlock | null)?.getLoadedModel?.() ?? null)
    : isIr
      ? ((block as CabBlock | null)?.getLoadedIr?.() ?? null)
      : null
  const libraryEntry = loaded ? (libraryEntries.find((e) => e.id === loaded.id) ?? null) : null
  const emptyText = isIr ? 'NO IR LOADED' : 'NO MODEL LOADED'

  const assetSublabel = isAssetKind ? (loaded?.name ?? undefined) : undefined
  // The tone's own title; a tone holds several captures, and `loaded.name` is just one of them.
  const toneTitle = libraryEntry?.tone?.title ?? libraryEntry?.toneTitle ?? undefined
  const assetTitle = toneTitle !== assetSublabel ? toneTitle : undefined

  const showDynamicsMeter =
    block != null && rig != null && (block.kind === 'compressor' || block.kind === 'noise-gate')

  /** Loads a local .nam / IR file into the selected block (the UPLOAD button's picker). */
  const loadFromFile = async (file: File) => {
    setLoadError(null)
    try {
      if (isIr) {
        if (!context) throw new Error('Power on the audio engine to load an IR.')
        assertIrFile(file)
        const buf = await file.arrayBuffer()
        assertIrBytes(buf)
        const audioBuffer = await context.decodeAudioData(buf)
        const cab = block as CabBlock | null
        if (!cab) throw new Error('Power on to load an IR.')
        const id = newLocalAssetId('ir')
        cab.loadIR(audioBuffer, cab.getIrMix(), { id, name: file.name })
        await saveLocalAsset({ id, kind: 'ir', name: file.name, blob: file })
      } else {
        assertModelFile(file)
        const json = await file.text()
        assertModelText(json)
        const amp = block as AmpBlock | null
        if (!amp) throw new Error('Power on to load a model.')
        const id = newLocalAssetId('model')
        await amp.loadModel(json, useSettingsStore.getState().namQuality, { id, name: file.name })
        await saveLocalAsset({
          id,
          kind: 'model',
          name: file.name,
          blob: new Blob([json], { type: 'application/json' }),
        })
      }
      useEngineVersion.getState().bump()
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error))
    }
  }

  const fileInputNode = isAssetKind && (
    <>
      <input
        ref={fileInputRef}
        type="file"
        accept={isIr ? 'audio/*,.wav' : '.nam'}
        className="srOnly"
        data-testid="asset-file-input"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0]
          if (file) void loadFromFile(file)
          e.target.value = ''
        }}
      />
      {loadError && <p className={styles.loadError}>{loadError}</p>}
    </>
  )

  const channelLetters = (
    <ChannelSelector
      blockId={blockId}
      rig={rig}
      context={context}
      variant={isMobile ? 'letters' : 'column'}
    />
  )

  const modelDetailsNode = isAssetKind && (
    <NamModelDetails
      when={detailsOpen}
      onLoadError={() => setDetailsOpen(false)}
      open={detailsOpen}
      onClose={() => setDetailsOpen(false)}
      kindLabel={label}
      loadedName={loaded?.name ?? null}
      entry={libraryEntry}
      slot={isIr ? 'ir' : 'model'}
      blockId={blockId}
      block={block}
      rig={rig}
      loadTarget={
        block
          ? {
              loadModel: (json: string, info: { id: string; name: string }) =>
                bumpAfterLoad(
                  (
                    block as unknown as {
                      loadModel: (
                        j: string,
                        s: unknown,
                        i: { id: string; name: string },
                      ) => Promise<unknown>
                    }
                  ).loadModel(json, 1, info),
                ),
              loadIR: (buffer: AudioBuffer, info: { id: string; name: string }) =>
                bumpAfterLoad(
                  (
                    block as unknown as {
                      loadIR: (b: AudioBuffer, m: number, i: { id: string; name: string }) => void
                    }
                  ).loadIR(buffer, 1, info),
                ),
            }
          : null
      }
      audioContext={context}
    />
  )

  const effectDetailsNode = !isNamCore && isEffectBlock && (
    <EffectDetailsDialog
      when={effectDetailsOpen}
      onLoadError={() => setEffectDetailsOpen(false)}
      open={effectDetailsOpen}
      onClose={() => setEffectDetailsOpen(false)}
      kind={instance.kind}
      blockId={blockId}
      rig={rig}
    />
  )

  if (isMobile) {
    const mobileHeaderControls = (
      <div className={styles.mobileHeaderControls}>
        {isAssetKind && (
          <HardwareButton
            size="small"
            label={isIr ? 'IR Details' : 'Model Details'}
            icon={<MixerIcon size={15} />}
            onClick={() => setDetailsOpen(true)}
            iconOnly
          />
        )}
        {!isNamCore && isEffectBlock && (
          <HardwareButton
            size="small"
            label={effectDetailsLabel}
            badge={mixerBadge || undefined}
            icon={<MixerIcon size={15} />}
            onClick={() => setEffectDetailsOpen(true)}
            iconOnly
          />
        )}
        {block && block.kind !== 'mixer' && !isRelay && (
          <HardwareButton
            size="small"
            icon={<PowerIcon size={14} />}
            active={!bypassed}
            tone="led-on"
            iconOnly
            onClick={() => {
              useGraphStore.getState().setBlockBypass(instance.id, !bypassed)
              ;(block as MaybeBypassable | null)?.setBypass?.(!bypassed)
            }}
            label={bypassed ? 'Bypassed - click to enable' : 'Click to bypass'}
            ariaLabel={bypassed ? `Enable ${label}` : `Bypass ${label}`}
          />
        )}
        {onOpenMenu && (
          <HardwareButton
            size="small"
            iconOnly
            icon={<DotsHorizontalIcon size={15} />}
            label={`Actions for ${label}`}
            onClick={() => onOpenMenu(blockId)}
          />
        )}
      </div>
    )

    const mobileMeters = block && (analyser || inputAnalyser) && (
      <div className={styles.mobileMeters} role="group" aria-label="Levels">
        <LiveMeter variant="horizontal" showText label="IN" analyser={inputAnalyser} />
        {showDynamicsMeter && (
          <DynamicsMeter rig={rig} blockId={blockId} kind={block.kind} horizontal />
        )}
        <LiveMeter variant="horizontal" showText label="OUT" analyser={analyser} />
      </div>
    )

    return (
      <>
        <BottomSheet
          open={mobileOpen}
          className={onOpenMenu && detent === 'half' ? styles.phoneSheet : undefined}
          modal={false}
          detent={detent}
          detents={['peek', 'half', 'full']}
          onDetentChange={changeDetent}
          onClose={() => onMobileClose?.()}
          title={label}
          {...(assetSublabel !== undefined && { subtitle: assetSublabel })}
          titleIcon={<BlockIcon kind={instance.kind} size={20} />}
          ariaLabel={`${label} inspector`}
          headerContent={mobileHeaderControls}
        >
          {fileInputNode}
          {isAssetKind && (
            <div className={styles.mobileAssetRow}>
              <HardwareButton
                size="small"
                fullWidth
                onClick={() =>
                  openBrowser({
                    blockId,
                    slot: isIr ? 'ir' : 'model',
                    gear: instance.kind as Gear,
                  })
                }
                label={loaded ? 'MODELS' : emptyText}
              />
              <HardwareButton
                size="small"
                fullWidth
                onClick={() => fileInputRef.current?.click()}
                label={`UPLOAD ${isIr ? 'IR' : 'NAM'}`}
              />
            </div>
          )}
          {isAssetKind && channelLetters}

          {!block && <p className={styles.empty}>Power on to edit this block.</p>}

          {block && rig && instance.kind === 'looper' && (
            <LooperControls rig={rig} muted={bypassed} />
          )}

          {block && isRelay && (
            <div className={`${styles.mobileParams} ${styles.relayControlsStacked}`}>
              <RelayLinkSelect blockId={instance.id} />
              <RelayHardwareControls blockId={instance.id} rig={rig} />
            </div>
          )}

          {block && schema.length > 0 && (
            <LiveBlockPresetBar
              kind={instance.kind}
              blockId={instance.id}
              block={block}
              variant="compact"
            />
          )}
          {block &&
            (schema.length > 0 ? (
              <EffectParamsPanel
                key={instance.id}
                blockId={instance.id}
                block={block}
                trailing={mobileMeters}
              />
            ) : (
              mobileMeters
            ))}

          {block && schema.length === 0 && !isAssetKind && !isRelay && (
            <p className={styles.empty}>This block has no editable parameters.</p>
          )}
        </BottomSheet>
        {modelDetailsNode}
        {effectDetailsNode}
      </>
    )
  }

  const desktopAssetButtons = isAssetKind && (
    <div className={styles.screenRow}>
      {fileInputNode}
      <HardwareButton
        onClick={() =>
          openBrowser({ blockId, slot: isIr ? 'ir' : 'model', gear: instance.kind as Gear })
        }
        title={`Browse Tone3000 ${label.toLowerCase()}s - or drop a ${isIr ? 'cabinet IR' : '.nam model'} file here`}
        label={loaded ? 'MODELS' : emptyText}
      />
      <HardwareButton
        onClick={() => fileInputRef.current?.click()}
        label={`UPLOAD ${isIr ? 'IR' : 'NAM'}`}
      />
    </div>
  )

  return (
    <div data-tour="block-inspector">
      <Panel
        className={styles.panel}
        icon={<BlockIcon kind={instance.kind} size={32} />}
        label={label}
        subtitle={assetTitle}
        {...(assetSublabel !== undefined && { sublabel: assetSublabel })}
      >
        <div className={styles.inspectorLayout}>
          <div className={styles.content}>
            {!block && (
              <div className={styles.meterAndParams}>
                <p className={styles.empty}>Power on to edit this block.</p>
                {isAssetKind && channelLetters}
                {desktopAssetButtons}
              </div>
            )}

            {block && schema.length > 0 && (
              <div className={styles.meterAndParams}>
                {isRelay && (
                  // Left of the Level/Trim knob, in the same row (issue #566).
                  <>
                    <div className={styles.relayControls}>
                      <RelayLinkSelect blockId={instance.id} />
                    </div>
                    <RelayHardwareControls blockId={instance.id} rig={rig} />
                  </>
                )}
                {loaded && (
                  <span className={styles.thumbnail}>
                    <ModelThumbnail
                      kind={instance.kind}
                      name={loaded.name}
                      imageUrl={libraryEntry?.tone?.images?.[0] ?? libraryEntry?.imageUrl ?? null}
                      onClick={() => setDetailsOpen(true)}
                    />
                  </span>
                )}
                {rig && instance.kind === 'looper' && <LooperControls rig={rig} muted={bypassed} />}
                {/* The Mixer already puts each channel in an inner panel of its own. */}
                <div
                  className={
                    GROUP_PANEL_KINDS.has(instance.kind)
                      ? undefined
                      : `${styles.params} ${instance.kind === 'looper' ? styles.looperParams : ''}`
                  }
                >
                  <EffectParamsPanel key={instance.id} blockId={instance.id} block={block} />
                </div>
                <LiveBlockPresetBar
                  kind={instance.kind}
                  blockId={instance.id}
                  block={block}
                  variant="compact"
                />
                {isAssetKind && channelLetters}
                {desktopAssetButtons}
                <div className={styles.buttons}>
                  {isAssetKind && (
                    <HardwareButton
                      label={isIr ? 'IR Details' : 'Model Details'}
                      icon={<MixerIcon size={15} />}
                      onClick={() => setDetailsOpen(true)}
                      iconOnly
                    ></HardwareButton>
                  )}
                  {!isNamCore && isEffectBlock && (
                    <HardwareButton
                      label={effectDetailsLabel}
                      badge={mixerBadge || undefined}
                      icon={<MixerIcon size={15} />}
                      onClick={() => setEffectDetailsOpen(true)}
                      iconOnly
                    ></HardwareButton>
                  )}
                  {block.kind !== 'mixer' && !isRelay && (
                    <HardwareButton
                      icon={<PowerIcon size={14} />}
                      active={!bypassed}
                      tone="led-on"
                      iconOnly
                      onClick={() => {
                        useGraphStore.getState().setBlockBypass(instance.id, !bypassed)
                        ;(block as MaybeBypassable | null)?.setBypass?.(!bypassed)
                      }}
                      label={bypassed ? 'Bypassed - click to enable' : 'Click to bypass'}
                      aria-label={bypassed ? `Enable ${label}` : `Bypass ${label}`}
                    ></HardwareButton>
                  )}
                </div>
                {block && (analyser || inputAnalyser) && (
                  <div className={styles.meters}>
                    {showDynamicsMeter && (
                      <DynamicsMeter rig={rig} blockId={blockId} kind={block.kind} />
                    )}
                    <LiveMeter variant="medium" label="IN" analyser={inputAnalyser} />
                    <LiveMeter variant="medium" label="OUT" analyser={analyser} />
                  </div>
                )}
              </div>
            )}
            {block && schema.length === 0 && !isAssetKind && (
              <div className={styles.meterAndParams}>
                <p className={styles.empty}>This block has no editable parameters.</p>
                {(analyser || inputAnalyser) && (
                  <div className={styles.meters}>
                    <LiveMeter variant="medium" label="IN" analyser={inputAnalyser} />
                    <LiveMeter variant="medium" label="OUT" analyser={analyser} />
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
        {modelDetailsNode}
        {effectDetailsNode}
      </Panel>
    </div>
  )
}
