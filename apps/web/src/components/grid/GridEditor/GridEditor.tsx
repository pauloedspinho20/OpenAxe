import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { AudioEngineActions, AudioEngineState } from '@/hooks/useAudioEngine'
import { isGraphLoad, planRelocation, useGraphStore } from '../../../state/graphStore'
import { isRestoringHistory } from '../../../state/historyStore'
import { wasPlacedSince } from '../../../state/placedBlocks'
import { noteMoves } from '../glide'
import { useGridLoading } from '../useGridLoading'
import { cardLetter } from '../ChannelSelector/channelText'
import { useIOStore } from '../../../state/ioStore'
import { minRequiredChannels } from '../../../state/channelRouting'
import type { GraphRig } from '../../../engine/GraphRig'
import {
  GRID_ROWS,
  GRID_COLS,
  IN_RAIL,
  OUT_RAIL,
  jack,
  jackKey,
  type Jack,
} from '../../../engine/gridConfig'
import type { BlockKind } from '../../../engine/blocks/Block'
import { BlockCard, REMOVE_TARGET_ATTR, type BlockDragInfo } from '../BlockCard/BlockCard'
import { BlockPalette, type PaletteDragInfo } from '../BlockPalette/BlockPalette'
import { CABLE_ROOT_ATTR, CableLayer, type DragPreview } from '../CableLayer/CableLayer'
import { AddBlockMenu } from '../AddBlockMenu/AddBlockMenu'
import { InputDeviceDialog } from '../InputDeviceDialog/InputDeviceDialog'
import { OutputDeviceDialog } from '../OutputDeviceDialog/OutputDeviceDialog'
import { getShellKind } from '../../../native/openaxe'
import { JackDisconnect } from '../JackDisconnect/JackDisconnect'
import { openCatalogForNewBlock } from '../openCatalogForNewBlock'
import { jackElementId, parseJackElementId } from '../jackId'
import { HardwareButton, HardwareKnob, toast, type BottomSheetDetent } from '@openaxe/ui'
import { LiveMeter, LiveStereoMeter } from '@/components/global/LiveMeter/LiveMeter'
import { BlockInspector } from '../BlockInspector/BlockInspector'
import { TunerDialog } from '../TunerDialog/TunerDialog'
import { Tuner } from '@/components/Tuner/Tuner'
import { blockInstanceLabel } from '../blockOptions'
import { BlockActionSheet } from '../BlockActionSheet/BlockActionSheet'
import { CopyToScenesDialog } from '../CopyToScenesDialog/CopyToScenesDialog'
import { useSelection } from '../../../state/selection'
import { useShortcutAction } from '../../../shortcuts/useAppShortcuts'
import { useIsMobile, useIsPhone } from '../../../hooks/useViewport'

import { canCableTo, toggleCable } from '../toggleCable'
import { CableOutputBar, CableSourceBar } from './CableBar'
import styles from './GridEditor.module.css'

export interface GridEditorProps {
  rig: GraphRig | null
  tunerAnalyser: AnalyserNode | null
  /** Per-channel taps for the stereo rail meters (issue #385). Optional so
   * existing call sites keep compiling; a null side reads as silence. */
  tunerAnalyserL?: AnalyserNode | null
  tunerAnalyserR?: AnalyserNode | null
  analyserL?: AnalyserNode | null
  analyserR?: AnalyserNode | null
  outputSelectionSupported: boolean
  context: AudioContext | null
  engine: AudioEngineState & AudioEngineActions
  /** The engine is starting or opening its first rig. */
  restoring?: boolean
}

const formatTrimValue = (v: number) => `${Math.round(v * 100)}%`
const formatMasterValue = (v: number) => v.toFixed(2)

/** No cables are drawn while a rig loads. */
const NO_EDGES: never[] = []

/** A phone's rails are one button high. */
const PHONE_KNOB = 30
const PHONE_RAIL_PX = 48

/** The middle of a column of the phone grid, from its 4px padding and gaps. */
const phoneLane = (row: number) =>
  `calc(${4 + row * 4}px + (100% - 20px) * ${(row + 0.5) / GRID_ROWS})`

function RailTrimKnob({ phone }: { phone: boolean }) {
  const inputGain = useIOStore((s) => s.inputGain)
  const setInputGain = useIOStore((s) => s.setInputGain)
  return (
    <HardwareKnob
      label="Trim"
      value={inputGain}
      min={0}
      max={2}
      defaultValue={1}
      onChange={setInputGain}
      formatValue={formatTrimValue}
      size={phone ? PHONE_KNOB : 46}
      labelPlacement={phone ? 'side' : 'below'}
    />
  )
}

function RailMasterKnob({ phone }: { phone: boolean }) {
  const masterLevel = useGraphStore((s) => s.masterLevel)
  const setMasterLevel = useGraphStore((s) => s.setMasterLevel)
  return (
    <HardwareKnob
      label="Output"
      description="Changing this changes it in all 8 scenes of the preset"
      value={masterLevel}
      max={1.5}
      defaultValue={1}
      onChange={setMasterLevel}
      formatValue={formatMasterValue}
      size={phone ? PHONE_KNOB : 46}
      labelPlacement={phone ? 'side' : 'below'}
    />
  )
}

export function GridEditor({
  rig,
  tunerAnalyser,
  tunerAnalyserL = null,
  tunerAnalyserR = null,
  analyserL = null,
  analyserR = null,
  outputSelectionSupported,
  context,
  engine,
  restoring = false,
}: GridEditorProps) {
  const blocksLayoutKey = useGraphStore((s) =>
    s.blocks
      .map((b) => {
        const channel = b.channels ? `${b.channel ?? 0}${cardLetter(b) ?? ''}` : ''
        return `${b.id}:${b.kind}:${b.row}:${b.col}:${b.bypass ? 1 : 0}:${channel}`
      })
      .join('|'),
  )
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const blocks = useMemo(() => useGraphStore.getState().blocks, [blocksLayoutKey])
  const edges = useGraphStore((s) => s.edges)
  const masterMuted = useGraphStore((s) => s.masterMuted)
  const setMasterMuted = useGraphStore((s) => s.setMasterMuted)
  // The output rail is always stereo; the input rail only when a stereo
  // input channel feeds the rig (issue #385).
  const isStereoInput = useIOStore((s) => s.inputChannel) === 'stereo'
  // Without the trims, which the grid doesn't show: a Trim drag must not re-render it.
  const railInputsKey = useIOStore((s) =>
    s.railInputs.map((p) => [p.port, p.channel, p.muted, p.label].join()).join(';'),
  )
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const railInputs = useMemo(() => useIOStore.getState().railInputs, [railInputsKey])
  const railOutputs = useIOStore((s) => s.railOutputs)
  const maxInputChannels = useIOStore((s) => s.maxInputChannels)
  const maxOutputChannels = useIOStore((s) => s.maxOutputChannels)
  const [addMenuCell, setAddMenuCell] = useState<{ row: number; col: number } | null>(null)
  const [addAfterId, setAddAfterId] = useState<string | null>(null)
  const [dragPreview, setDragPreview] = useState<DragPreview | null>(null)
  const [blockDrag, setBlockDrag] = useState<BlockDragInfo | null>(null)
  const [paletteDrag, setPaletteDrag] = useState<PaletteDragInfo | null>(null)
  const [inputDialogOpen, setInputDialogOpen] = useState(false)
  const [outputDialogOpen, setOutputDialogOpen] = useState(false)
  const isPluginShell = getShellKind() === 'plugin'
  const draggingJackRef = useRef<string | null>(null)
  const [tunerOpen, setTunerOpen] = useState(false)
  useShortcutAction('tuner', { run: () => setTunerOpen((open) => !open), isOpen: () => tunerOpen })
  const isMobile = useIsMobile()
  const isPhone = useIsPhone()
  const selectedBlockId = useSelection((s) => s.selectedBlockId)

  // Two-tap + confirm cabling (mobile)
  const [pendingJackId, setPendingJackId] = useState<string | null>(null)
  const [pendingTargetId, setPendingTargetId] = useState<string | null>(null)
  const [actionSheetBlockId, setActionSheetBlockId] = useState<string | null>(null)
  const [wireMode, setWireMode] = useState(false)
  const [inspectorOpen, setInspectorOpen] = useState(false)
  const [detent, setDetent] = useState<BottomSheetDetent>('half')
  // Phones: where the cables being edited start, or null.
  const [cableSource, setCableSource] = useState<Jack | null>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)

  // Every edit that gives a block another cell, undo included, but not another preset:
  // its blocks can have the same ids, and are not the same ones moving.
  useEffect(
    () =>
      useGraphStore.subscribe((state, prev) => {
        if (!gridRef.current || (isGraphLoad() && !isRestoringHistory())) return
        noteMoves(gridRef.current, prev.blocks, state.blocks)
      }),
    [],
  )

  const loadingSince = useGridLoading(restoring)
  const loading = loadingSince !== null
  // A card that goes while it is held can't say that the drag ended.
  useEffect(() => {
    if (loading) setBlockDrag(null)
  }, [loading])

  const outHasCable = !loading && edges.some((e) => e.to.blockId === OUT_RAIL)

  const clearPending = () => {
    setPendingJackId(null)
    setPendingTargetId(null)
  }

  const beginDrag = (el: HTMLElement, fromJackId: string, e: React.PointerEvent) => {
    e.preventDefault()
    try {
      el.setPointerCapture(e.pointerId)
    } catch {}
    draggingJackRef.current = fromJackId
    setDragPreview({ fromJackId, clientX: e.clientX, clientY: e.clientY })
  }

  const handlePointerDown = (e: React.PointerEvent) => {
    const jackEl = (e.target as Element).closest('[data-jack-id]') as HTMLElement | null
    if (!jackEl) return
    const side = jackEl.dataset.jackSide
    const jackId = jackEl.dataset.jackId!

    // Coarse pointer: use two-tap + confirm flow instead of drag
    const isCoarse =
      (typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) ||
      isMobile
    if (isCoarse) {
      // If we already have a pending output and tap an input, set target and show confirm
      if (pendingJackId && side === 'in') {
        setPendingTargetId(jackId)
        return
      }
      // Tapping an output arms it
      if (side === 'out') {
        // Tapping same jack again disarms
        if (pendingJackId === jackId) {
          clearPending()
        } else {
          setPendingJackId(jackId)
          setPendingTargetId(null)
        }
        return
      }
      // Tapping an occupied input: arm its source output for rewire
      if (side === 'in') {
        const { jack: toJack } = parseJackElementId(jackId)
        const existing = useGraphStore
          .getState()
          .edges.find((edge) => jackKey(edge.to) === jackKey(toJack))
        if (!existing) return
        const sourceId = jackElementId(existing.from.blockId, 'out', existing.from.port)
        // Don't disconnect yet — only on confirm rewire; just arm
        setPendingJackId(sourceId)
        setPendingTargetId(null)
        return
      }
      return
    }

    if (side === 'out') {
      beginDrag(jackEl, jackId, e)
      return
    }

    if (side === 'in') {
      const { jack: toJack } = parseJackElementId(jackId)
      const existing = useGraphStore
        .getState()
        .edges.find((edge) => jackKey(edge.to) === jackKey(toJack))
      if (!existing) return
      useGraphStore.getState().disconnect(existing.id)
      beginDrag(jackEl, jackElementId(existing.from.blockId, 'out', existing.from.port), e)
    }
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!draggingJackRef.current) return
    setDragPreview((prev) => (prev ? { ...prev, clientX: e.clientX, clientY: e.clientY } : prev))
  }

  const handlePointerUp = (e: React.PointerEvent) => {
    const fromJackId = draggingJackRef.current
    draggingJackRef.current = null
    setDragPreview(null)
    if (!fromJackId) return

    const targetEl = document
      .elementFromPoint(e.clientX, e.clientY)
      ?.closest('[data-jack-id]') as HTMLElement | null
    if (!targetEl || targetEl.dataset.jackSide !== 'in') return

    const { jack: fromJack } = parseJackElementId(fromJackId)
    const { jack: toJack } = parseJackElementId(targetEl.dataset.jackId!)
    const result = useGraphStore.getState().connect(fromJack, toJack)
    if (!result.ok) {
      toast.warning("Can't connect those", { description: result.reason })
    }
  }

  const handleConfirmConnect = () => {
    if (!pendingJackId || !pendingTargetId) return
    const { jack: fromJack } = parseJackElementId(pendingJackId)
    const { jack: toJack } = parseJackElementId(pendingTargetId)
    // If rewire (target occupied), disconnect first
    const existing = useGraphStore
      .getState()
      .edges.find((edge) => jackKey(edge.to) === jackKey(toJack))
    if (existing) {
      useGraphStore.getState().disconnect(existing.id)
    }
    const result = useGraphStore.getState().connect(fromJack, toJack)
    if (!result.ok) {
      toast.warning("Can't connect those", { description: result.reason })
    }
    clearPending()
  }

  // Always the add menu, whatever is selected: blocks are moved by holding and dragging.
  const handleEmptyCellClick = (row: number, col: number) => {
    if (!cableSource) setAddMenuCell({ row, col })
  }

  const handleAddQuick = () => {
    const latestBlocks = useGraphStore.getState().blocks
    for (let col = 0; col < GRID_COLS; col++) {
      for (let row = 0; row < GRID_ROWS; row++) {
        if (!latestBlocks.some((b) => b.row === row && b.col === col)) {
          setAddMenuCell({ row, col })
          return
        }
      }
    }
    toast.warning('Grid is full', { description: 'Remove a block to make room.' })
  }

  // The card reports every pointer move; only a new cell or state changes what is drawn here.
  const handleBlockDrag = useCallback(
    (next: BlockDragInfo | null) =>
      setBlockDrag((prev) =>
        prev &&
        next &&
        prev.id === next.id &&
        prev.valid === next.valid &&
        prev.held === next.held &&
        prev.overRemove === next.overRemove &&
        prev.cell?.row === next.cell?.row &&
        prev.cell?.col === next.cell?.col
          ? prev
          : next,
      ),
    [],
  )

  const handleSelectBlock = useCallback(() => {
    if (isMobile) setInspectorOpen(true)
  }, [isMobile])

  const handleCableTap = (blockId: string) => {
    if (!cableSource) return
    if (blockId === cableSource.blockId) setCableSource(null)
    else toggleCable(cableSource, jack(blockId))
  }

  const handleDisconnect = useCallback((edgeId: string) => {
    useGraphStore.getState().disconnect(edgeId)
  }, [])

  // Multi-I/O visible rail ports (issue #697): union of configured ports and any
  // ports referenced by loaded rig cables (never silently dropping cables).
  const visibleInPorts = useMemo(() => {
    const ports = new Set<number>(railInputs.map((p) => p.port))
    for (const e of edges) {
      if (e.from.blockId === IN_RAIL && e.from.port >= 0 && e.from.port < GRID_ROWS) {
        ports.add(e.from.port)
      }
    }
    ports.add(0)
    return [...ports].sort((a, b) => a - b)
  }, [railInputs, edges])

  const visibleOutPorts = useMemo(() => {
    const ports = new Set<number>(railOutputs.map((p) => p.port))
    for (const e of edges) {
      if (e.to.blockId === OUT_RAIL && e.to.port >= 0 && e.to.port < GRID_ROWS) {
        ports.add(e.to.port)
      }
    }
    ports.add(0)
    return [...ports].sort((a, b) => a - b)
  }, [railOutputs, edges])

  const multiIn = !isPluginShell && visibleInPorts.length > 1
  const multiOut = !isPluginShell && visibleOutPorts.length > 1
  const cableRecomputeKey = `${blocksLayoutKey}|${isMobile ? 1 : 0}|in:${visibleInPorts.join(',')}|out:${visibleOutPorts.join(',')}`

  // A phone's one input or output jack is over the column of the block it is wired to.
  const railLane = (rail: 'from' | 'to') => {
    const edge = edges.find((e) => e[rail].blockId === (rail === 'from' ? IN_RAIL : OUT_RAIL))
    const wired = edge?.[rail === 'from' ? 'to' : 'from'].blockId
    const row = blocks.find((b) => b.id === wired)?.row ?? 0
    return isPhone ? { left: phoneLane(row) } : undefined
  }

  const activeDrag = blockDrag ?? paletteDrag
  const dragged = blockDrag ? blocks.find((b) => b.id === blockDrag.id) : undefined
  // The block a drop would swap with, which shows faded in the cell it would go to.
  const swapWith =
    blockDrag?.valid && blockDrag.cell
      ? blocks.find(
          (b) =>
            b.id !== blockDrag.id && b.row === blockDrag.cell!.row && b.col === blockDrag.cell!.col,
        )
      : undefined
  // The two are drawn in each other's cells, so with the cables the swap would give them.
  const swapWithId = swapWith?.id
  const draggedId = dragged?.id
  const shownEdges = useMemo(() => {
    const other = blocks.find((b) => b.id === swapWithId)
    if (!draggedId || !other) return edges
    const plan = planRelocation({ blocks, edges }, draggedId, other.row, other.col)
    return plan.ok ? plan.edges : edges
  }, [blocks, edges, draggedId, swapWithId])
  // A block can go while its cables are being edited (undo, another preset).
  const cabling =
    isPhone &&
    cableSource !== null &&
    (cableSource.blockId === IN_RAIL || blocks.some((b) => b.id === cableSource.blockId))
      ? cableSource
      : null

  // While a rig loads, only the blocks placed since then show: they will be in it.
  const isHidden = (blockId: string) =>
    loadingSince !== null && !wasPlacedSince(blockId, loadingSince)

  const cells = []
  for (let row = 0; row < GRID_ROWS; row++) {
    for (let col = 0; col < GRID_COLS; col++) {
      const block = blocks.find((b) => b.row === row && b.col === col)
      const isDragTarget = activeDrag?.cell?.row === row && activeDrag?.cell?.col === col
      const dragClass = isDragTarget
        ? activeDrag.valid
          ? styles.addCellDragOver
          : styles.addCellDragOverInvalid
        : ''
      // On mobile transpose, visual row/col are swapped so signal flows top→bottom
      const visualRow = isMobile ? col + 1 : row + 1
      const visualCol = isMobile ? row + 1 : col + 1
      cells.push(
        <div
          key={`${row}-${col}`}
          className={styles.cell}
          style={
            {
              gridRow: visualRow,
              gridColumn: visualCol,
              '--wave': visualRow + visualCol,
            } as React.CSSProperties
          }
          data-held={(block && blockDrag?.held && blockDrag.id === block.id) || undefined}
        >
          {block && isHidden(block.id) ? (
            <div className={styles.addCell} />
          ) : block ? (
            <BlockCard
              key={block.id}
              instance={block}
              rig={rig}
              onDragChange={handleBlockDrag}
              armedJackId={pendingJackId}
              onOpenMenu={setActionSheetBlockId}
              onSelectBlock={handleSelectBlock}
              compact={isPhone}
              cableRole={
                cabling
                  ? block.id === cabling.blockId
                    ? 'source'
                    : canCableTo({ blocks, edges }, cabling, block.id)
                      ? 'target'
                      : 'blocked'
                  : undefined
              }
              onCableTap={handleCableTap}
              refusesDrop={
                isDragTarget && !!blockDrag && blockDrag.id !== block.id && !blockDrag.valid
              }
              yieldRow={block === swapWith ? dragged?.row : undefined}
              yieldCol={block === swapWith ? dragged?.col : undefined}
            />
          ) : (
            <button
              type="button"
              className={`${styles.addCell} ${dragClass}`}
              onClick={() => handleEmptyCellClick(row, col)}
              aria-label={`Add a block at row ${row + 1}, column ${col + 1}`}
            >
              +
            </button>
          )}
        </div>,
      )
    }
  }

  const actionSheetBlock = actionSheetBlockId
    ? blocks.find((b) => b.id === actionSheetBlockId)
    : null
  const [lastActionSheet, setLastActionSheet] = useState<{ id: string; label: string } | null>(null)
  if (
    actionSheetBlock &&
    (lastActionSheet?.id !== actionSheetBlock.id ||
      lastActionSheet.label !== blockInstanceLabel(actionSheetBlock, blocks))
  ) {
    setLastActionSheet({
      id: actionSheetBlock.id,
      label: blockInstanceLabel(actionSheetBlock, blocks),
    })
  }
  const displayActionSheet = actionSheetBlock
    ? { id: actionSheetBlock.id, label: blockInstanceLabel(actionSheetBlock, blocks) }
    : lastActionSheet

  // Clear pending when clicking outside jacks
  const handleWrapClick = (e: React.MouseEvent) => {
    const target = e.target as Element
    if (!target.closest('[data-jack-id]') && pendingJackId && !pendingTargetId) {
      // don't clear immediately if user is just picking — require explicit cancel or outside tap
      // we clear on outside tap
      if (!target.closest(`.${styles.pendingBar}`)) clearPending()
    }
  }

  const selectedBlock = selectedBlockId
    ? (blocks.find((b) => b.id === selectedBlockId) ?? null)
    : null
  const mobileInspectorOpen = isMobile && inspectorOpen && selectedBlock !== null
  const editing = isPhone && mobileInspectorOpen
  const addAfter = blocks.find((b) => b.id === addAfterId)

  // The block being edited stays in view above its sheet, and the one being cabled
  // between the rails.
  const inViewId = editing ? selectedBlockId : (cabling?.blockId ?? null)
  useLayoutEffect(() => {
    const scroller = scrollerRef.current
    if (!scroller || !inViewId) return
    const card = scroller.querySelector(`[data-block-id="${CSS.escape(inViewId)}"]`)
    if (!card) return
    const box = scroller.getBoundingClientRect()
    const at = card.getBoundingClientRect()
    const rail = editing ? 0 : PHONE_RAIL_PX
    if (at.top >= box.top + rail && at.bottom <= box.bottom - rail) return
    scroller.scrollTop += at.top - box.top - (box.height - at.height) / 2
  }, [editing, inViewId, detent])

  return (
    <div
      className={`${styles.editor} ${isPhone ? styles.phone : ''}`}
      data-editing={editing ? detent : undefined}
    >
      {!isMobile && <BlockInspector rig={rig} context={context} />}
      {isMobile && !isPhone && (
        <div className={styles.mobileToolbar} role="toolbar" aria-label="Pedalboard actions">
          <HardwareButton size="small" label="+ Add" onClick={handleAddQuick} />
          <HardwareButton
            size="small"
            label="Wire"
            active={wireMode}
            onClick={() => {
              setWireMode((v) => !v)
              clearPending()
            }}
            title="Toggle touch cabling mode"
          />
          <HardwareButton size="small" label="Tuner" onClick={() => setTunerOpen(true)} />
          {selectedBlock && !inspectorOpen && (
            <HardwareButton
              size="small"
              variant="accent"
              label={`Edit ${blockInstanceLabel(selectedBlock, blocks)}`}
              onClick={() => setInspectorOpen(true)}
            />
          )}
        </div>
      )}
      {(pendingJackId || pendingTargetId) && (
        <div className={styles.pendingBar} data-testid="pending-bar">
          <span className={styles.pendingText}>
            {!pendingJackId
              ? 'Tap an output jack to start'
              : !pendingTargetId
                ? 'Output armed — now tap an input jack'
                : `Ready: ${pendingJackId} → ${pendingTargetId}`}
          </span>
          <div className={styles.pendingActions}>
            {pendingJackId && pendingTargetId && (
              <HardwareButton label="Connect" onClick={handleConfirmConnect} />
            )}
            <HardwareButton label="Cancel" onClick={clearPending} />
          </div>
        </div>
      )}
      <div
        ref={scrollerRef}
        className={styles.wrap}
        data-grid-scroller={isPhone || undefined}
        data-wire-mode={isMobile && wireMode ? 'true' : 'false'}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onClick={handleWrapClick}
      >
        <div className={styles.boardInner} {...{ [CABLE_ROOT_ATTR]: '' }}>
          <CableLayer
            edges={loading ? NO_EDGES : shownEdges}
            recomputeKey={cableRecomputeKey}
            dragPreview={dragPreview}
            pendingConnection={
              pendingJackId && pendingTargetId
                ? { fromJackId: pendingJackId, toJackId: pendingTargetId }
                : null
            }
            vertical={isMobile}
            compact={isPhone}
            onDisconnect={handleDisconnect}
          />

          <div className={`${styles.rail} ${styles.railIn}`} data-tour="rail-input">
            {cabling && (
              <CableSourceBar
                source={cabling}
                inPorts={isPluginShell ? [0] : visibleInPorts}
                onSource={setCableSource}
                onDone={() => setCableSource(null)}
              />
            )}
            <HardwareButton
              fullWidth={!isMobile}
              size="small"
              active={engine.diPlaying}
              tone="on"
              label={engine.diPlaying ? 'SAMPLE' : 'INPUT'}
              onClick={() => setInputDialogOpen(true)}
              title={
                engine.diPlaying
                  ? 'Sample is playing — click to open DI audition'
                  : isPluginShell
                    ? 'Input channel'
                    : 'Input device and channel'
              }
            />

            <button
              type="button"
              className={styles.tunerSection}
              data-tour="tuner-trigger"
              onClick={() => setTunerOpen(true)}
              aria-label="Open tuner"
              title="Open the full-size tuner (mutes output)"
            >
              <div className={styles.tunerLive}>
                <Tuner analyser={tunerAnalyser} />
              </div>
            </button>

            <RailTrimKnob phone={isPhone} />
            <div className={styles.railMeter}>
              {isStereoInput ? (
                <LiveStereoMeter
                  label="Input"
                  analyserL={tunerAnalyserL}
                  analyserR={tunerAnalyserR}
                  variant={isMobile ? 'horizontal' : 'segments'}
                />
              ) : (
                <LiveMeter
                  label="Input"
                  analyser={tunerAnalyser}
                  variant={isMobile ? 'horizontal' : 'segments'}
                />
              )}
            </div>
            {multiIn ? (
              visibleInPorts.map((port) => {
                const cfg = railInputs.find((p) => p.port === port)
                const unavailable = !cfg || minRequiredChannels(cfg.channel) > maxInputChannels
                const muted = cfg?.muted ?? false
                const pct = `${((port + 0.5) / GRID_ROWS) * 100}%`
                const posStyle = isPhone
                  ? { left: phoneLane(port) }
                  : isMobile
                    ? { left: pct }
                    : { top: pct }
                const portTitle = cfg?.label
                  ? `IN ${port + 1} (${cfg.label}) — tap then tap input, or drag`
                  : `IN ${port + 1} — tap then tap input, or drag`
                return (
                  <span
                    key={port}
                    className={`${styles.railJackWrap} ${styles.railJackWrapRight}`}
                    style={posStyle}
                  >
                    <span
                      className={`${styles.railJack} ${pendingJackId === jackElementId(IN_RAIL, 'out', port) ? styles.railJackArmed : ''} ${muted || unavailable ? styles.railJackInactive : ''}`}
                      data-jack-id={jackElementId(IN_RAIL, 'out', port)}
                      data-jack-side="out"
                      aria-label={`IN ${port + 1}${cfg?.label ? ` ${cfg.label}` : ''}`}
                      title={
                        unavailable
                          ? `${portTitle} (unavailable on current device)`
                          : muted
                            ? `${portTitle} (muted)`
                            : portTitle
                      }
                    />
                    <span className={styles.railJackBadge} aria-hidden="true">
                      {port + 1}
                    </span>
                  </span>
                )
              })
            ) : (
              <span
                className={`${styles.railJackWrap} ${styles.railJackWrapRight}`}
                style={railLane('from')}
              >
                <span
                  className={`${styles.railJack} ${pendingJackId === jackElementId(IN_RAIL, 'out', 0) ? styles.railJackArmed : ''}`}
                  data-jack-id={jackElementId(IN_RAIL, 'out', 0)}
                  data-jack-side="out"
                  title="Output — tap then tap input, or drag"
                />
              </span>
            )}
          </div>

          <div
            ref={gridRef}
            className={styles.grid}
            data-grid-bounds
            data-loading={loading || undefined}
            aria-busy={loading}
            data-tour="signal-grid"
            data-transposed={isMobile ? 'true' : 'false'}
          >
            {cells}
          </div>
          <span className={styles.loadingStatus} role="status">
            {loading ? 'Loading rig' : ''}
          </span>

          <div className={`${styles.rail} ${styles.railOut}`} data-tour="rail-output">
            {cabling && (
              <CableOutputBar
                source={cabling}
                outPorts={isPluginShell ? [0] : visibleOutPorts}
                onToggle={(to) => toggleCable(cabling, to)}
              />
            )}
            {isPhone && blockDrag?.held && (
              <div
                className={`${styles.removeTarget} ${blockDrag.overRemove ? styles.removeTargetOver : ''}`}
                {...{ [REMOVE_TARGET_ATTR]: '' }}
              >
                Drop here to remove
              </div>
            )}
            <HardwareButton
              fullWidth={!isMobile}
              size="small"
              label="OUTPUT"
              onClick={() => setOutputDialogOpen(true)}
              disabled={isPluginShell}
              title={
                isPluginShell ? "The DAW takes this plugin's output" : 'Output device and channel'
              }
            />
            <HardwareButton
              fullWidth={!isMobile}
              size="small"
              variant="danger"
              label="MUTE"
              active={masterMuted}
              tone="on"
              onClick={() => setMasterMuted(!masterMuted)}
            />

            <RailMasterKnob phone={isPhone} />

            <div className={styles.railMeter}>
              <LiveStereoMeter
                label="Output"
                analyserL={analyserL}
                analyserR={analyserR}
                variant={isMobile ? 'horizontal' : 'segments'}
              />
            </div>

            {multiOut ? (
              visibleOutPorts.map((port) => {
                const cfg = railOutputs.find((p) => p.port === port)
                const unavailable = !cfg || minRequiredChannels(cfg.channel) > maxOutputChannels
                const muted = cfg?.muted ?? false
                const portHasCable = edges.some(
                  (e) => e.to.blockId === OUT_RAIL && e.to.port === port,
                )
                const pct = `${((port + 0.5) / GRID_ROWS) * 100}%`
                const posStyle = isPhone
                  ? { left: phoneLane(port) }
                  : isMobile
                    ? { left: pct }
                    : { top: pct }
                const portTitle = cfg?.label ? `OUT ${port + 1} (${cfg.label})` : `OUT ${port + 1}`
                return (
                  <span
                    key={port}
                    className={`${styles.railJackWrap} ${styles.railJackWrapLeft}`}
                    style={posStyle}
                  >
                    <span
                      className={`${styles.railJack} ${pendingTargetId === jackElementId(OUT_RAIL, 'in', port) ? styles.railJackArmed : ''} ${muted || unavailable ? styles.railJackInactive : ''}`}
                      data-jack-id={jackElementId(OUT_RAIL, 'in', port)}
                      data-jack-side="in"
                      aria-label={portTitle}
                      title={
                        portHasCable
                          ? `${portTitle} — tap to rewire or click badge to disconnect`
                          : `${portTitle} — tap output then here, or drag`
                      }
                    />
                    <span className={styles.railJackBadgeOut} aria-hidden="true">
                      {port + 1}
                    </span>
                    {portHasCable && (
                      <JackDisconnect
                        label={`Disconnect ${portTitle} from the grid`}
                        onDisconnect={() =>
                          useGraphStore.getState().disconnectConnections(jack(OUT_RAIL, port), 'in')
                        }
                      />
                    )}
                  </span>
                )
              })
            ) : (
              <span
                className={`${styles.railJackWrap} ${styles.railJackWrapLeft}`}
                style={railLane('to')}
              >
                <span
                  className={`${styles.railJack} ${pendingTargetId === jackElementId(OUT_RAIL, 'in', 0) ? styles.railJackArmed : ''}`}
                  data-jack-id={jackElementId(OUT_RAIL, 'in', 0)}
                  data-jack-side="in"
                  title={
                    outHasCable
                      ? 'Tap to rewire or click badge to disconnect — or drag'
                      : 'Input — tap output then here, or drag'
                  }
                />
                {outHasCable && (
                  <JackDisconnect
                    label="Disconnect output from the grid"
                    onDisconnect={() =>
                      useGraphStore.getState().disconnectConnections(jack(OUT_RAIL, 0), 'in')
                    }
                  />
                )}
              </span>
            )}
          </div>
        </div>
      </div>

      <AddBlockMenu
        open={!!addMenuCell || !!addAfter}
        onPick={(kind: BlockKind) => {
          let id: string
          if (addAfter) {
            const added = useGraphStore.getState().insertBlockAfter(addAfter.id, kind)
            setAddAfterId(null)
            if (!added.ok) {
              toast.error("Can't add a block here", { description: added.reason })
              return
            }
            id = added.id
          } else if (addMenuCell) {
            id = useGraphStore.getState().addBlock(kind, addMenuCell.row, addMenuCell.col)
          } else {
            return
          }
          openCatalogForNewBlock(id, kind)
          if (isMobile) setInspectorOpen(true)
          setAddMenuCell(null)
        }}
        onClose={() => {
          setAddMenuCell(null)
          setAddAfterId(null)
        }}
      />

      {!isMobile && <BlockPalette tunerAnalyser={tunerAnalyser} onDragChange={setPaletteDrag} />}

      {isMobile && (
        <BlockInspector
          rig={rig}
          context={context}
          mobileOpen={mobileInspectorOpen}
          onMobileClose={() => setInspectorOpen(false)}
          onMobileDetentChange={setDetent}
          onOpenMenu={isPhone ? setActionSheetBlockId : undefined}
        />
      )}

      <CopyToScenesDialog />

      {displayActionSheet && (
        <BlockActionSheet
          open={!!actionSheetBlock}
          label={displayActionSheet.label}
          blockId={displayActionSheet.id}
          onClose={() => setActionSheetBlockId(null)}
          onAddAfter={isPhone ? () => setAddAfterId(displayActionSheet.id) : undefined}
          onEditCables={
            isPhone
              ? () => {
                  setInspectorOpen(false)
                  setCableSource(jack(displayActionSheet.id))
                }
              : undefined
          }
        />
      )}

      <InputDeviceDialog
        open={inputDialogOpen}
        onClose={() => setInputDialogOpen(false)}
        engine={engine}
      />

      {!isPluginShell && (
        <OutputDeviceDialog
          open={outputDialogOpen}
          onClose={() => setOutputDialogOpen(false)}
          outputSelectionSupported={outputSelectionSupported}
          rig={rig}
          analyserL={analyserL}
          analyserR={analyserR}
        />
      )}
      <TunerDialog open={tunerOpen} onClose={() => setTunerOpen(false)} analyser={tunerAnalyser} />
    </div>
  )
}
