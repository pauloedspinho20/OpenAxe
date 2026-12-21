import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ElementPicker } from './ElementPicker'
import { DevCaptureSession, blobToBase64, type VideoRecorderHandle } from './captureEngine'
import type {
  CaptureTarget,
  CapturedArtifact,
  DocPageEntry,
  LandingSpotItem,
  LandingSpotSection,
  MediaShotItem,
  MediaSpotsReport,
} from './types'
import styles from './MediaStudioOverlay.module.css'

interface TourAnchorOption {
  label: string
  selector: string
  element: HTMLElement
}

function collectVisibleAnchors(): TourAnchorOption[] {
  const options: TourAnchorOption[] = []
  const seen = new Set<HTMLElement>()

  const dialogs = document.querySelectorAll<HTMLElement>('[role="dialog"]')
  for (const dlg of dialogs) {
    if (dlg.closest('[data-media-studio-ui="true"]')) continue
    const rect = dlg.getBoundingClientRect()
    if (rect.width < 20 || rect.height < 20) continue
    const aria = dlg.getAttribute('aria-label') || 'Dialog'
    seen.add(dlg)
    options.push({
      label: `Dialog: ${aria}`,
      selector: `[role="dialog"][aria-label="${aria}"]`,
      element: dlg,
    })
  }

  const tours = document.querySelectorAll<HTMLElement>('[data-tour]')
  for (const el of tours) {
    if (seen.has(el) || el.closest('[data-media-studio-ui="true"]')) continue
    const rect = el.getBoundingClientRect()
    if (rect.width < 20 || rect.height < 20) continue
    const id = el.getAttribute('data-tour') ?? ''
    if (!id) continue
    seen.add(el)
    options.push({
      label: `Component: ${id}`,
      selector: `[data-tour="${id}"]`,
      element: el,
    })
  }

  return options
}

function slugifyFileName(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
}

/**
 * Local dev-only Media Capture Studio.
 * Lets developers pick any page or component, capture a screenshot or video,
 * preview it against existing landing/docs spots, and replace or insert it
 * directly into apps/landing via the Vite dev middleware.
 */
export function MediaStudioOverlay() {
  const [open, setOpen] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('media-studio') === '1'
    } catch {
      return false
    }
  })
  const [collapsed, setCollapsed] = useState(false)
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null)
  const drawerRef = useRef<HTMLElement | null>(null)
  const dragRef = useRef<{ startX: number; startY: number; origX: number; origY: number } | null>(
    null,
  )
  const [hiddenForCapture, setHiddenForCapture] = useState(false)
  const [picking, setPicking] = useState(false)
  const [target, setTarget] = useState<CaptureTarget>({
    mode: 'viewport',
    label: 'Full Viewport',
    element: null,
  })
  const [paddingPx, setPaddingPx] = useState(16)
  const [videoFormat, setVideoFormat] = useState<'webm' | 'mp4'>('webm')
  const [includeAudio, setIncludeAudio] = useState(false)
  const [recording, setRecording] = useState(false)
  const [recSeconds, setRecSeconds] = useState(0)

  const [artifact, setArtifact] = useState<CapturedArtifact | null>(null)
  const [report, setReport] = useState<MediaSpotsReport | null>(null)
  const [spotTab, setSpotTab] = useState<'landing' | 'existing' | 'docs'>('landing')
  const [landingFilter, setLandingFilter] = useState<'all' | LandingSpotSection>('all')
  const [selectedLandingId, setSelectedLandingId] = useState<string>('')
  const [landingFileName, setLandingFileName] = useState('')
  const [landingAlt, setLandingAlt] = useState('')
  const [search, setSearch] = useState('')
  const [onlyEmptyDocs, setOnlyEmptyDocs] = useState(false)
  const [selectedShotId, setSelectedShotId] = useState<string>('')
  const [applyVideoToPages, setApplyVideoToPages] = useState(true)
  const [selectedVideoPages, setSelectedVideoPages] = useState<string[]>([])
  const [selectedPageFile, setSelectedPageFile] = useState<string>('')
  const [selectedSection, setSelectedSection] = useState<string>('(Intro)')
  const [newFileName, setNewFileName] = useState('')
  const [newAlt, setNewAlt] = useState('')

  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)
  const [anchors, setAnchors] = useState<TourAnchorOption[]>([])

  const sessionRef = useRef<DevCaptureSession | null>(null)
  const recorderRef = useRef<VideoRecorderHandle | null>(null)

  const getSession = useCallback(() => {
    if (!sessionRef.current) sessionRef.current = new DevCaptureSession()
    return sessionRef.current
  }, [])

  useEffect(() => {
    return () => {
      sessionRef.current?.dispose()
    }
  }, [])

  useEffect(() => {
    return () => {
      if (artifact?.previewUrl) URL.revokeObjectURL(artifact.previewUrl)
    }
  }, [artifact])

  const loadSpots = useCallback(async () => {
    try {
      const res = await fetch('/__media-studio/spots')
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const data = (await res.json()) as MediaSpotsReport
      setReport(data)
    } catch (err) {
      setStatus({
        kind: 'err',
        text: `Failed to load landing spots: ${err instanceof Error ? err.message : String(err)}`,
      })
    }
  }, [])

  useEffect(() => {
    if (open) {
      void loadSpots()
      setAnchors(collectVisibleAnchors())
    }
  }, [open, loadSpots])

  // Keyboard shortcut: Alt+Shift+M toggles Media Studio
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.shiftKey && e.key.toLowerCase() === 'm') {
        e.preventDefault()
        setOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!recording) return
    const timer = window.setInterval(() => setRecSeconds((s) => s + 1), 1000)
    return () => window.clearInterval(timer)
  }, [recording])

  const handleHeaderPointerDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button')) return
    const el = drawerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    dragRef.current = {
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
    }
    e.currentTarget.setPointerCapture(e.pointerId)
  }, [])

  const handleHeaderPointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const el = drawerRef.current
    if (!drag || !el) return
    const rect = el.getBoundingClientRect()
    const maxX = Math.max(8, window.innerWidth - rect.width - 8)
    const maxY = Math.max(8, window.innerHeight - rect.height - 8)
    const nextX = Math.min(maxX, Math.max(8, drag.origX + (e.clientX - drag.startX)))
    const nextY = Math.min(maxY, Math.max(8, drag.origY + (e.clientY - drag.startY)))
    setPos({ x: nextX, y: nextY })
  }, [])

  const handleHeaderPointerUp = useCallback(() => {
    dragRef.current = null
  }, [])

  const filteredLandingSpots = useMemo(() => {
    if (!report) return []
    const q = search.trim().toLowerCase()
    return (report.landingSpots ?? []).filter((spot) => {
      if (landingFilter !== 'all' && spot.section !== landingFilter) return false
      if (!q) return true
      return (
        spot.title.toLowerCase().includes(q) ||
        spot.subtitle.toLowerCase().includes(q) ||
        spot.id.toLowerCase().includes(q) ||
        spot.file.toLowerCase().includes(q) ||
        (spot.imageFile ?? '').toLowerCase().includes(q)
      )
    })
  }, [report, search, landingFilter])

  const selectedLandingSpot: LandingSpotItem | undefined = useMemo(
    () => report?.landingSpots?.find((s) => s.id === selectedLandingId),
    [report, selectedLandingId],
  )

  const filteredShots = useMemo(() => {
    if (!report) return []
    const q = search.trim().toLowerCase()
    if (!q) return report.shots
    return report.shots.filter(
      (s) =>
        s.id.toLowerCase().includes(q) ||
        s.group.toLowerCase().includes(q) ||
        s.view.toLowerCase().includes(q) ||
        s.alt.toLowerCase().includes(q) ||
        s.spots.some((sp) => sp.file.toLowerCase().includes(q)),
    )
  }, [report, search])

  const filteredDocPages = useMemo(() => {
    if (!report) return []
    const q = search.trim().toLowerCase()
    return report.docPages.filter((p) => {
      if (onlyEmptyDocs && p.totalMedia > 0) return false
      if (!q) return true
      return (
        p.title.toLowerCase().includes(q) ||
        p.file.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.sections.some((s) => s.heading.toLowerCase().includes(q))
      )
    })
  }, [report, search, onlyEmptyDocs])

  const selectedShot: MediaShotItem | undefined = useMemo(
    () => report?.shots.find((s) => s.id === selectedShotId),
    [report, selectedShotId],
  )

  const editableVideoPages = useMemo(
    () =>
      (selectedShot?.spots ?? [])
        .map((s) => s.file)
        .filter(
          (f) =>
            (f.startsWith('apps/landing/src/content/') && /\.(md|mdx)$/.test(f)) ||
            (f.startsWith('apps/landing/src/components/home/') && f.endsWith('.astro')) ||
            f === 'apps/landing/src/data/rooms.ts',
        ),
    [selectedShot],
  )

  const existingVideoForShot = useMemo(
    () =>
      selectedShot
        ? report?.videos.find(
            (v) =>
              v.publicUrl === `/media/${selectedShot.id}.webm` ||
              v.publicUrl === `/media/${selectedShot.id}.mp4`,
          )
        : undefined,
    [report, selectedShot],
  )

  useEffect(() => {
    setSelectedVideoPages(editableVideoPages)
  }, [editableVideoPages])

  const selectedDocPage: DocPageEntry | undefined = useMemo(
    () => report?.docPages.find((p) => p.file === selectedPageFile),
    [report, selectedPageFile],
  )

  const selectedDocSection = useMemo(
    () => selectedDocPage?.sections.find((s) => s.heading === selectedSection),
    [selectedDocPage, selectedSection],
  )

  const handleCaptureScreenshot = async () => {
    setStatus(null)
    setBusy(true)
    setHiddenForCapture(true)
    try {
      const el = target.mode === 'element' ? target.element : null
      const result = await getSession().captureScreenshot(el, paddingPx)
      setArtifact(result)
      setStatus({ kind: 'ok', text: `Captured ${result.width}×${result.height} screenshot.` })
    } catch (err) {
      setStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Screenshot capture failed',
      })
    } finally {
      setHiddenForCapture(false)
      setBusy(false)
    }
  }

  const handleToggleRecording = async () => {
    setStatus(null)
    if (recording && recorderRef.current) {
      setBusy(true)
      try {
        const result = await recorderRef.current.stop()
        recorderRef.current = null
        setRecording(false)
        setHiddenForCapture(false)
        setArtifact(result)
        const sec = ((result.durationMs ?? 0) / 1000).toFixed(1)
        const kb = (result.blob.size / 1024).toFixed(0)
        setStatus({
          kind: 'ok',
          text: `Recorded ${sec}s video (${result.width}×${result.height}, ${kb} KB).`,
        })
      } catch (err) {
        setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Stop failed' })
      } finally {
        setBusy(false)
      }
      return
    }

    setBusy(true)
    setHiddenForCapture(true)
    try {
      const el = target.mode === 'element' ? target.element : null
      const handle = await getSession().startVideoRecording({
        element: el,
        paddingPx: el ? paddingPx : 0,
        format: videoFormat,
        includeAudio,
        fps: 30,
      })
      recorderRef.current = handle
      setRecSeconds(0)
      setRecording(true)
    } catch (err) {
      setHiddenForCapture(false)
      setStatus({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Video recording failed to start',
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveToLandingSpot = async (mode: 'replace-file' | 'dedicated') => {
    if (!artifact || !selectedLandingSpot) return
    setBusy(true)
    setStatus(null)
    try {
      const dataBase64 = await blobToBase64(artifact.blob)
      const altText = landingAlt.trim() || selectedLandingSpot.alt

      if (artifact.kind === 'image') {
        let targetFile = selectedLandingSpot.imageFile ?? ''
        if (mode === 'dedicated' || !targetFile) {
          const baseName = slugifyFileName(
            landingFileName || selectedLandingSpot.recommendedFileName || selectedLandingSpot.id,
          )
          if (!baseName) {
            setStatus({ kind: 'err', text: 'Enter a valid filename first.' })
            setBusy(false)
            return
          }
          targetFile = `apps/landing/src/assets/screenshots/${baseName}.webp`
        }

        const saveRes = await fetch('/__media-studio/save-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64, targetFile, quality: 90 }),
        })
        const saveJson = (await saveRes.json()) as {
          ok?: boolean
          error?: string
          sizeBytes?: number
        }
        if (!saveRes.ok || !saveJson.ok) {
          throw new Error(saveJson.error ?? `HTTP ${saveRes.status}`)
        }

        if (
          mode === 'dedicated' ||
          !selectedLandingSpot.imageFile ||
          altText !== selectedLandingSpot.alt
        ) {
          const applyRes = await fetch('/__media-studio/apply-landing-spot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              spotKind: selectedLandingSpot.kind,
              pageFile: selectedLandingSpot.file,
              roomId: selectedLandingSpot.roomId,
              mediaType: 'image',
              assetFile: targetFile,
              alt: altText,
            }),
          })
          const applyJson = (await applyRes.json()) as { ok?: boolean; error?: string }
          if (!applyRes.ok || !applyJson.ok) {
            throw new Error(applyJson.error ?? `HTTP ${applyRes.status}`)
          }
        }

        setStatus({
          kind: 'ok',
          text:
            mode === 'dedicated'
              ? `Saved ${targetFile.split('/').pop()} and wired it to ${selectedLandingSpot.title} (${((saveJson.sizeBytes ?? 0) / 1024).toFixed(1)} KB).`
              : `Replaced ${targetFile.split('/').pop()} for ${selectedLandingSpot.title} (${((saveJson.sizeBytes ?? 0) / 1024).toFixed(1)} KB).`,
        })
      } else {
        if (!selectedLandingSpot.supportsVideo) {
          setStatus({ kind: 'err', text: `${selectedLandingSpot.title} only supports images.` })
          setBusy(false)
          return
        }
        const baseName = slugifyFileName(
          landingFileName || selectedLandingSpot.recommendedFileName || selectedLandingSpot.id,
        )
        if (!baseName) {
          setStatus({ kind: 'err', text: 'Enter a valid filename first.' })
          setBusy(false)
          return
        }
        const ext = artifact.mimeType.includes('mp4') ? 'mp4' : 'webm'
        const targetFile = `apps/landing/public/media/${baseName}.${ext}`
        const saveRes = await fetch('/__media-studio/save-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64, targetFile }),
        })
        const saveJson = (await saveRes.json()) as {
          ok?: boolean
          error?: string
          publicUrl?: string
          sizeBytes?: number
        }
        if (!saveRes.ok || !saveJson.ok || !saveJson.publicUrl) {
          throw new Error(saveJson.error ?? `HTTP ${saveRes.status}`)
        }

        const applyRes = await fetch('/__media-studio/apply-landing-spot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            spotKind: selectedLandingSpot.kind,
            pageFile: selectedLandingSpot.file,
            roomId: selectedLandingSpot.roomId,
            mediaType: 'video',
            videoUrl: saveJson.publicUrl,
          }),
        })
        const applyJson = (await applyRes.json()) as { ok?: boolean; error?: string }
        if (!applyRes.ok || !applyJson.ok) {
          throw new Error(applyJson.error ?? `HTTP ${applyRes.status}`)
        }

        setStatus({
          kind: 'ok',
          text: `Saved ${saveJson.publicUrl} (${((saveJson.sizeBytes ?? 0) / 1024).toFixed(0)} KB) and applied to ${selectedLandingSpot.title}.`,
        })
      }

      await loadSpots()
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed' })
    } finally {
      setBusy(false)
    }
  }

  const handleClearLandingVideo = async () => {
    if (!selectedLandingSpot?.videoUrl) return
    setBusy(true)
    setStatus(null)
    try {
      const res = await fetch('/__media-studio/apply-landing-spot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          spotKind: selectedLandingSpot.kind,
          pageFile: selectedLandingSpot.file,
          roomId: selectedLandingSpot.roomId,
          mediaType: 'video',
          videoUrl: null,
        }),
      })
      const json = (await res.json()) as { ok?: boolean; error?: string }
      if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      setStatus({
        kind: 'ok',
        text: `Reverted ${selectedLandingSpot.title} to its static screenshot.`,
      })
      await loadSpots()
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Update failed' })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveToExisting = async () => {
    if (!artifact || !selectedShot) return
    setBusy(true)
    setStatus(null)
    try {
      const dataBase64 = await blobToBase64(artifact.blob)
      if (artifact.kind === 'image') {
        const res = await fetch('/__media-studio/save-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            dataBase64,
            targetFile: selectedShot.file,
            quality: 90,
          }),
        })
        const json = (await res.json()) as { ok?: boolean; error?: string; sizeBytes?: number }
        if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
        setStatus({
          kind: 'ok',
          text: `Replaced ${selectedShot.id} (${((json.sizeBytes ?? 0) / 1024).toFixed(1)} KB).`,
        })
      } else {
        const ext = artifact.mimeType.includes('mp4') ? 'mp4' : 'webm'
        const targetFile = `apps/landing/public/media/${selectedShot.id}.${ext}`
        const res = await fetch('/__media-studio/save-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64, targetFile }),
        })
        const json = (await res.json()) as {
          ok?: boolean
          error?: string
          publicUrl?: string
          sizeBytes?: number
        }
        if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)

        let appliedCount = 0
        if (applyVideoToPages && selectedVideoPages.length > 0 && json.publicUrl) {
          const applyRes = await fetch('/__media-studio/apply-video', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              shotId: selectedShot.id,
              videoUrl: json.publicUrl,
              spotFiles: selectedVideoPages,
              label: selectedShot.alt,
            }),
          })
          const applyJson = (await applyRes.json()) as {
            ok?: boolean
            error?: string
            updatedFiles?: string[]
          }
          if (!applyRes.ok || !applyJson.ok) {
            throw new Error(applyJson.error ?? `HTTP ${applyRes.status}`)
          }
          appliedCount = applyJson.updatedFiles?.length ?? 0
        }

        setStatus({
          kind: 'ok',
          text:
            appliedCount > 0
              ? `Saved ${json.publicUrl} (${((json.sizeBytes ?? 0) / 1024).toFixed(0)} KB) and updated ${appliedCount} page(s).`
              : `Saved video to ${json.publicUrl} (${((json.sizeBytes ?? 0) / 1024).toFixed(0)} KB).`,
        })
      }
      await loadSpots()
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed' })
    } finally {
      setBusy(false)
    }
  }

  const handleApplyExistingVideo = async () => {
    if (!selectedShot || !existingVideoForShot || selectedVideoPages.length === 0) return
    setBusy(true)
    setStatus(null)
    try {
      const res = await fetch('/__media-studio/apply-video', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shotId: selectedShot.id,
          videoUrl: existingVideoForShot.publicUrl,
          spotFiles: selectedVideoPages,
          label: selectedShot.alt,
        }),
      })
      const json = (await res.json()) as {
        ok?: boolean
        error?: string
        updatedFiles?: string[]
      }
      if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      const count = json.updatedFiles?.length ?? 0
      setStatus({
        kind: 'ok',
        text:
          count > 0
            ? `Applied ${existingVideoForShot.publicUrl} to ${count} page(s).`
            : `Selected page(s) already use ${existingVideoForShot.publicUrl}.`,
      })
      await loadSpots()
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Apply failed' })
    } finally {
      setBusy(false)
    }
  }

  const handleSaveAndInsert = async (mode: 'append' | 'replace' | 'copy') => {
    if (!artifact || !selectedDocPage) return
    const baseName = slugifyFileName(
      newFileName || selectedDocPage.title || target.label || 'openaxe-capture',
    )
    if (!baseName) {
      setStatus({ kind: 'err', text: 'Enter a valid filename first.' })
      return
    }
    const altText = newAlt.trim() || `${selectedDocPage.title} in OpenAxe`
    setBusy(true)
    setStatus(null)
    try {
      const dataBase64 = await blobToBase64(artifact.blob)
      let savedAssetFile = ''
      if (artifact.kind === 'image') {
        savedAssetFile = `apps/landing/src/assets/screenshots/${baseName}.webp`
        const res = await fetch('/__media-studio/save-image', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64, targetFile: savedAssetFile, quality: 90 }),
        })
        const json = (await res.json()) as { ok?: boolean; error?: string }
        if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      } else {
        const ext = artifact.mimeType.includes('mp4') ? 'mp4' : 'webm'
        savedAssetFile = `apps/landing/public/media/${baseName}.${ext}`
        const res = await fetch('/__media-studio/save-video', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ dataBase64, targetFile: savedAssetFile }),
        })
        const json = (await res.json()) as { ok?: boolean; error?: string }
        if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
      }

      if (mode !== 'copy') {
        const res = await fetch('/__media-studio/insert-spot', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            pageFile: selectedDocPage.file,
            assetFile: savedAssetFile,
            mediaType: artifact.kind,
            alt: altText,
            label: selectedDocPage.title,
            sectionHeading: selectedSection,
            mode,
          }),
        })
        const json = (await res.json()) as { ok?: boolean; error?: string; snippet?: string }
        if (!res.ok || !json.ok) throw new Error(json.error ?? `HTTP ${res.status}`)
        setStatus({
          kind: 'ok',
          text: `${mode === 'replace' ? 'Replaced' : 'Inserted'} ${baseName} under ${selectedSection} in ${selectedDocPage.file.replace('apps/landing/src/content/', '')}.`,
        })
      } else {
        const snippet =
          artifact.kind === 'video'
            ? `<video src="/media/${baseName}.${artifact.mimeType.includes('mp4') ? 'mp4' : 'webm'}" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>`
            : `![${altText}](../../assets/screenshots/${baseName}.webp)`
        await navigator.clipboard?.writeText(snippet).catch(() => {})
        setStatus({
          kind: 'ok',
          text: `Saved ${savedAssetFile}. Snippet copied to clipboard.`,
        })
      }
      await loadSpots()
    } catch (err) {
      setStatus({ kind: 'err', text: err instanceof Error ? err.message : 'Save failed' })
    } finally {
      setBusy(false)
    }
  }

  if (hiddenForCapture) {
    return recording ? (
      <div className={styles.recPill} data-media-studio-ui="true">
        <span className={`${styles.dot} ${styles.dotRecording}`} />
        <span>REC {recSeconds}s</span>
        <button
          type="button"
          className={`${styles.btn} ${styles.btnDanger}`}
          onClick={() => void handleToggleRecording()}
        >
          Stop
        </button>
      </div>
    ) : null
  }

  return (
    <>
      <ElementPicker
        active={picking}
        onSelect={(element, label, selector) => {
          setTarget({ mode: 'element', label, selector, element })
          setPicking(false)
        }}
        onCancel={() => setPicking(false)}
      />

      {!open ? (
        // Hide the floating bottom-right pill under browser automation (Playwright E2E,
        // screenshot capture) so it never intercepts clicks on mobile dialog buttons.
        // Alt+Shift+M and ?media-studio=1 still open the drawer on demand.
        typeof navigator !== 'undefined' && navigator.webdriver ? null : (
          <button
            type="button"
            className={styles.launcher}
            data-media-studio-ui="true"
            title="Open Dev Media Capture Studio (Alt+Shift+M)"
            onClick={() => setOpen(true)}
          >
            <span className={styles.dot} />
            MEDIA
          </button>
        )
      ) : (
        <aside
          ref={drawerRef}
          className={`${styles.drawer} ${collapsed ? styles.drawerCollapsed : ''}`}
          style={pos ? { left: pos.x, top: pos.y } : { right: 14, bottom: 14 }}
          data-media-studio-ui="true"
          aria-label="Dev Media Capture Studio"
        >
          <div
            className={styles.header}
            title="Drag to move · double-click to collapse"
            onPointerDown={handleHeaderPointerDown}
            onPointerMove={handleHeaderPointerMove}
            onPointerUp={handleHeaderPointerUp}
            onPointerCancel={handleHeaderPointerUp}
            onDoubleClick={() => setCollapsed((c) => !c)}
          >
            <div className={styles.title}>
              <span className={styles.dot} />
              Media Studio
              <span className={styles.badge}>DEV</span>
            </div>
            <div className={styles.row}>
              {!collapsed && (
                <button
                  type="button"
                  className={styles.btn}
                  onClick={() => {
                    setAnchors(collectVisibleAnchors())
                    void loadSpots()
                  }}
                >
                  Refresh
                </button>
              )}
              <button
                type="button"
                className={styles.btn}
                title={collapsed ? 'Expand Media Studio' : 'Collapse Media Studio'}
                onClick={() => setCollapsed((c) => !c)}
              >
                {collapsed ? '+' : '−'}
              </button>
              <button type="button" className={styles.btn} onClick={() => setOpen(false)}>
                Close
              </button>
            </div>
          </div>

          {!collapsed && (
            <div className={styles.body}>
              {/* 1. Target Selection */}
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>1. Target Page / Component</span>
                  <span>{target.label}</span>
                </div>
                <div className={styles.row}>
                  <button
                    type="button"
                    className={`${styles.btn} ${target.mode === 'viewport' ? styles.btnActive : ''}`}
                    onClick={() =>
                      setTarget({ mode: 'viewport', label: 'Full Viewport', element: null })
                    }
                  >
                    Full Page
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${picking ? styles.btnPrimary : ''}`}
                    onClick={() => setPicking((p) => !p)}
                  >
                    {picking ? 'Click any element… (Esc)' : 'Pick Element'}
                  </button>
                </div>
                <select
                  className={styles.select}
                  aria-label="Quick component target"
                  value={target.selector ?? ''}
                  onChange={(e) => {
                    const sel = e.target.value
                    if (!sel) {
                      setTarget({ mode: 'viewport', label: 'Full Viewport', element: null })
                      return
                    }
                    const match = anchors.find((a) => a.selector === sel)
                    if (match) {
                      setTarget({
                        mode: 'element',
                        label: match.label,
                        selector: match.selector,
                        element: match.element,
                      })
                    }
                  }}
                >
                  <option value="">Or pick a visible dialog / [data-tour] anchor…</option>
                  {anchors.map((a) => (
                    <option key={a.selector} value={a.selector}>
                      {a.label}
                    </option>
                  ))}
                </select>
                {target.mode === 'element' && (
                  <div className={styles.row}>
                    <label className={styles.meta} htmlFor="ms-padding">
                      Padding: {paddingPx}px
                    </label>
                    <input
                      id="ms-padding"
                      type="range"
                      min={0}
                      max={40}
                      step={4}
                      value={paddingPx}
                      onChange={(e) => setPaddingPx(Number(e.target.value))}
                    />
                  </div>
                )}
              </div>

              {/* 2. Capture Controls */}
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>2. Capture Screenshot or Video</span>
                </div>
                <div className={styles.row}>
                  <button
                    type="button"
                    className={`${styles.btn} ${styles.btnPrimary}`}
                    disabled={busy || recording}
                    onClick={() => void handleCaptureScreenshot()}
                  >
                    Capture Screenshot
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${recording ? styles.btnDanger : ''}`}
                    disabled={busy}
                    onClick={() => void handleToggleRecording()}
                  >
                    {recording ? `Stop (${recSeconds}s)` : 'Record Video'}
                  </button>
                  <select
                    className={styles.select}
                    style={{ width: 84 }}
                    aria-label="Video container format"
                    value={videoFormat}
                    onChange={(e) => setVideoFormat(e.target.value as 'webm' | 'mp4')}
                  >
                    <option value="webm">WebM</option>
                    <option value="mp4">MP4</option>
                  </select>
                  <label className={styles.checkbox}>
                    <input
                      type="checkbox"
                      checked={includeAudio}
                      onChange={(e) => setIncludeAudio(e.target.checked)}
                    />
                    Audio
                  </label>
                </div>

                {artifact && (
                  <div
                    className={
                      (spotTab === 'existing' &&
                        selectedShot?.exists &&
                        artifact.kind === 'image') ||
                      (spotTab === 'landing' &&
                        selectedLandingSpot?.imageExists &&
                        selectedLandingSpot.imageFile &&
                        artifact.kind === 'image')
                        ? styles.previewGrid
                        : styles.previewSingle
                    }
                  >
                    {spotTab === 'existing' &&
                      selectedShot?.exists &&
                      artifact.kind === 'image' && (
                        <div className={styles.previewBox}>
                          <span className={styles.meta}>Current ({selectedShot.id})</span>
                          <img
                            src={`/__media-studio/asset?path=${encodeURIComponent(selectedShot.file)}&t=${report?.generatedAt ?? ''}`}
                            alt={selectedShot.alt}
                          />
                        </div>
                      )}
                    {spotTab === 'landing' &&
                      selectedLandingSpot?.imageExists &&
                      selectedLandingSpot.imageFile &&
                      artifact.kind === 'image' && (
                        <div className={styles.previewBox}>
                          <span className={styles.meta}>Current ({selectedLandingSpot.title})</span>
                          <img
                            src={`/__media-studio/asset?path=${encodeURIComponent(selectedLandingSpot.imageFile)}&t=${report?.generatedAt ?? ''}`}
                            alt={selectedLandingSpot.alt}
                          />
                        </div>
                      )}
                    <div className={styles.previewBox}>
                      <span className={styles.meta}>
                        New ({artifact.width}×{artifact.height} ·{' '}
                        {(artifact.blob.size / 1024).toFixed(0)} KB)
                      </span>
                      {artifact.kind === 'image' ? (
                        <img src={artifact.previewUrl} alt="Captured preview" />
                      ) : (
                        <video src={artifact.previewUrl} controls muted loop playsInline />
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* 3. Destination Spots */}
              <div className={styles.section}>
                <div className={styles.sectionTitle}>
                  <span>3. Landing &amp; Docs Spots</span>
                  {report && (
                    <span>
                      {report.summary.existingShots}/{report.summary.totalShots} shots ·{' '}
                      {report.summary.unillustratedCount} empty
                    </span>
                  )}
                </div>

                <div className={styles.row}>
                  <button
                    type="button"
                    className={`${styles.btn} ${spotTab === 'landing' ? styles.btnActive : ''}`}
                    onClick={() => setSpotTab('landing')}
                  >
                    Landing ({report?.landingSpots?.length ?? 0})
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${spotTab === 'existing' ? styles.btnActive : ''}`}
                    onClick={() => setSpotTab('existing')}
                  >
                    Manifest ({report?.summary.totalShots ?? 0})
                  </button>
                  <button
                    type="button"
                    className={`${styles.btn} ${spotTab === 'docs' ? styles.btnActive : ''}`}
                    onClick={() => setSpotTab('docs')}
                  >
                    Docs ({report?.docPages.length ?? 0})
                  </button>
                </div>

                <input
                  type="search"
                  className={styles.input}
                  placeholder={
                    spotTab === 'landing'
                      ? 'Filter homepage, features, or blog spots…'
                      : 'Filter by shot ID, doc page, view, or group…'
                  }
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />

                {spotTab === 'landing' ? (
                  <>
                    <div className={styles.row}>
                      {(
                        [
                          ['all', 'All'],
                          ['home', 'Homepage'],
                          ['features', 'Features'],
                          ['blog', 'Blog'],
                        ] as const
                      ).map(([key, label]) => (
                        <button
                          key={key}
                          type="button"
                          className={`${styles.btn} ${landingFilter === key ? styles.btnActive : ''}`}
                          onClick={() => setLandingFilter(key)}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <div className={styles.spotList}>
                      {filteredLandingSpots.map((spot) => (
                        <button
                          key={spot.id}
                          type="button"
                          className={`${styles.spotItem} ${selectedLandingId === spot.id ? styles.spotItemSelected : ''}`}
                          onClick={() => {
                            setSelectedLandingId(spot.id)
                            setLandingFileName(spot.recommendedFileName)
                            setLandingAlt(spot.alt)
                          }}
                        >
                          <div>
                            <div className={styles.spotName}>
                              {spot.title}
                              {spot.videoUrl && ' · VIDEO'}
                              {!spot.imageExists && ' · MISSING'}
                            </div>
                            <div className={styles.spotSub}>
                              {spot.subtitle}
                              {spot.imageFile ? ` · ${spot.imageFile.split('/').pop()}` : ''}
                            </div>
                          </div>
                          <span className={styles.meta}>
                            {spot.imageExists
                              ? `${(spot.imageSizeBytes / 1024).toFixed(0)} KB`
                              : '—'}
                          </span>
                        </button>
                      ))}
                    </div>
                    {selectedLandingSpot && (
                      <>
                        {!artifact &&
                          selectedLandingSpot.imageExists &&
                          selectedLandingSpot.imageFile && (
                            <div className={styles.previewBox}>
                              <span className={styles.meta}>
                                Current ({selectedLandingSpot.imageFile.split('/').pop()}
                                {selectedLandingSpot.videoUrl
                                  ? ` · video: ${selectedLandingSpot.videoUrl}`
                                  : ''}
                                )
                              </span>
                              <img
                                src={`/__media-studio/asset?path=${encodeURIComponent(selectedLandingSpot.imageFile)}&t=${report?.generatedAt ?? ''}`}
                                alt={selectedLandingSpot.alt}
                              />
                            </div>
                          )}
                        {selectedLandingSpot.sharedRefs.length > 1 && (
                          <div className={styles.meta}>
                            Current image is shared with {selectedLandingSpot.sharedRefs.length}{' '}
                            files — use “Save as Dedicated” to avoid changing other pages.
                          </div>
                        )}
                        <input
                          type="text"
                          className={styles.input}
                          placeholder="Dedicated asset filename (without extension)"
                          value={landingFileName}
                          onChange={(e) => setLandingFileName(e.target.value)}
                        />
                        <input
                          type="text"
                          className={styles.input}
                          placeholder="Alt text"
                          value={landingAlt}
                          onChange={(e) => setLandingAlt(e.target.value)}
                        />
                        <div className={styles.row}>
                          {artifact?.kind === 'video' ? (
                            <button
                              type="button"
                              className={`${styles.btn} ${styles.btnPrimary}`}
                              disabled={!selectedLandingSpot.supportsVideo || busy}
                              onClick={() => void handleSaveToLandingSpot('dedicated')}
                            >
                              {selectedLandingSpot.supportsVideo
                                ? `Save & Apply Video to ${selectedLandingSpot.title}`
                                : 'Video not supported for this spot'}
                            </button>
                          ) : (
                            <>
                              {selectedLandingSpot.imageFile && (
                                <button
                                  type="button"
                                  className={`${styles.btn} ${styles.btnPrimary}`}
                                  disabled={!artifact || busy}
                                  onClick={() => void handleSaveToLandingSpot('replace-file')}
                                >
                                  Replace {selectedLandingSpot.imageFile.split('/').pop()}
                                </button>
                              )}
                              <button
                                type="button"
                                className={
                                  selectedLandingSpot.imageFile
                                    ? styles.btn
                                    : `${styles.btn} ${styles.btnPrimary}`
                                }
                                disabled={!artifact || busy}
                                onClick={() => void handleSaveToLandingSpot('dedicated')}
                              >
                                Save as Dedicated Image
                              </button>
                            </>
                          )}
                          {selectedLandingSpot.videoUrl && (
                            <button
                              type="button"
                              className={styles.btn}
                              disabled={busy}
                              onClick={() => void handleClearLandingVideo()}
                            >
                              Revert to Image
                            </button>
                          )}
                        </div>
                      </>
                    )}
                  </>
                ) : spotTab === 'existing' ? (
                  <>
                    <div className={styles.spotList}>
                      {filteredShots.map((shot) => (
                        <button
                          key={shot.id}
                          type="button"
                          className={`${styles.spotItem} ${selectedShotId === shot.id ? styles.spotItemSelected : ''}`}
                          onClick={() => setSelectedShotId(shot.id)}
                        >
                          <div>
                            <div className={styles.spotName}>
                              {shot.id} {!shot.exists && '· MISSING'}
                            </div>
                            <div className={styles.spotSub}>
                              {shot.scope} · {shot.group} · {shot.spots.length} spot(s)
                            </div>
                          </div>
                          <span className={styles.meta}>
                            {shot.exists ? `${(shot.sizeBytes / 1024).toFixed(0)} KB` : '—'}
                          </span>
                        </button>
                      ))}
                    </div>
                    {selectedShot && (
                      <div className={styles.meta}>
                        Used in:{' '}
                        {selectedShot.spots
                          .map((s) => s.file.replace('apps/landing/src/', ''))
                          .join(', ')}
                      </div>
                    )}
                    {selectedShot &&
                      editableVideoPages.length > 0 &&
                      (artifact?.kind === 'video' || existingVideoForShot) && (
                        <div className={styles.section} style={{ padding: 8 }}>
                          <label className={styles.checkbox}>
                            <input
                              type="checkbox"
                              checked={applyVideoToPages}
                              onChange={(e) => setApplyVideoToPages(e.target.checked)}
                            />
                            Use video on selected page(s)
                          </label>
                          {applyVideoToPages && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                              {editableVideoPages.map((pageFile) => {
                                const checked = selectedVideoPages.includes(pageFile)
                                return (
                                  <label key={pageFile} className={styles.checkbox}>
                                    <input
                                      type="checkbox"
                                      checked={checked}
                                      onChange={(e) =>
                                        setSelectedVideoPages((prev) =>
                                          e.target.checked
                                            ? [...prev, pageFile]
                                            : prev.filter((f) => f !== pageFile),
                                        )
                                      }
                                    />
                                    <span>{pageFile.replace('apps/landing/src/', '')}</span>
                                  </label>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    <button
                      type="button"
                      className={`${styles.btn} ${styles.btnPrimary}`}
                      disabled={!artifact || !selectedShot || busy}
                      onClick={() => void handleSaveToExisting()}
                    >
                      {artifact?.kind === 'video'
                        ? applyVideoToPages && selectedVideoPages.length > 0
                          ? `Save Video & Update ${selectedVideoPages.length} Page(s)`
                          : `Save Video for "${selectedShot?.id ?? '…'}"`
                        : `Replace "${selectedShot?.id ?? '…'}"`}
                    </button>
                    {selectedShot && existingVideoForShot && artifact?.kind !== 'video' && (
                      <button
                        type="button"
                        className={styles.btn}
                        disabled={busy || !applyVideoToPages || selectedVideoPages.length === 0}
                        onClick={() => void handleApplyExistingVideo()}
                      >
                        Apply Existing {existingVideoForShot.publicUrl} to{' '}
                        {selectedVideoPages.length} Page(s)
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <label className={styles.checkbox}>
                      <input
                        type="checkbox"
                        checked={onlyEmptyDocs}
                        onChange={(e) => setOnlyEmptyDocs(e.target.checked)}
                      />
                      Only pages with no media yet ({report?.summary.unillustratedCount ?? 0})
                    </label>
                    <div className={styles.spotList}>
                      {filteredDocPages.map((page) => (
                        <button
                          key={page.file}
                          type="button"
                          className={`${styles.spotItem} ${selectedPageFile === page.file ? styles.spotItemSelected : ''}`}
                          onClick={() => {
                            setSelectedPageFile(page.file)
                            const firstEmpty =
                              page.sections.find((s) => s.media.length === 0)?.heading ??
                              page.sections[0]?.heading ??
                              '(Intro)'
                            setSelectedSection(firstEmpty)
                            const secSlug =
                              firstEmpty === '(Intro)'
                                ? ''
                                : `-${slugifyFileName(firstEmpty.replace(/^##\s+/, ''))}`
                            setNewFileName(`doc-${slugifyFileName(page.title)}${secSlug}`)
                            setNewAlt(`${page.title} in OpenAxe`)
                          }}
                        >
                          <div>
                            <div className={styles.spotName}>{page.title}</div>
                            <div className={styles.spotSub}>
                              {page.file.replace('apps/landing/src/content/docs/', '')}
                            </div>
                          </div>
                          <span className={styles.meta}>
                            {page.totalMedia} media · {page.sections.length} sec
                          </span>
                        </button>
                      ))}
                    </div>
                    {selectedDocPage && (
                      <>
                        <select
                          className={styles.select}
                          aria-label="Target doc section"
                          value={selectedSection}
                          onChange={(e) => {
                            const heading = e.target.value
                            setSelectedSection(heading)
                            const secSlug =
                              heading === '(Intro)'
                                ? ''
                                : `-${slugifyFileName(heading.replace(/^##\s+/, ''))}`
                            setNewFileName(
                              `doc-${slugifyFileName(selectedDocPage.title)}${secSlug}`,
                            )
                            setNewAlt(
                              heading === '(Intro)'
                                ? `${selectedDocPage.title} in OpenAxe`
                                : `${selectedDocPage.title}: ${heading.replace(/^##\s+/, '')}`,
                            )
                          }}
                        >
                          {selectedDocPage.sections.map((sec) => (
                            <option key={sec.heading} value={sec.heading}>
                              {sec.heading} (
                              {sec.media.length > 0 ? `${sec.media.length} media` : 'empty'})
                            </option>
                          ))}
                        </select>
                        <input
                          type="text"
                          className={styles.input}
                          placeholder="Asset filename (without extension)"
                          value={newFileName}
                          onChange={(e) => setNewFileName(e.target.value)}
                        />
                        <input
                          type="text"
                          className={styles.input}
                          placeholder="Alt text / caption"
                          value={newAlt}
                          onChange={(e) => setNewAlt(e.target.value)}
                        />
                        <div className={styles.row}>
                          <button
                            type="button"
                            className={`${styles.btn} ${styles.btnPrimary}`}
                            disabled={!artifact || busy}
                            onClick={() => void handleSaveAndInsert('append')}
                          >
                            Insert in Section
                          </button>
                          {selectedDocSection && selectedDocSection.media.length > 0 && (
                            <button
                              type="button"
                              className={styles.btn}
                              disabled={!artifact || busy}
                              onClick={() => void handleSaveAndInsert('replace')}
                            >
                              Replace Section Media
                            </button>
                          )}
                          <button
                            type="button"
                            className={styles.btn}
                            disabled={!artifact || busy}
                            onClick={() => void handleSaveAndInsert('copy')}
                          >
                            Copy Snippet
                          </button>
                        </div>
                      </>
                    )}
                  </>
                )}
              </div>

              {status && (
                <div className={status.kind === 'ok' ? styles.statusOk : styles.statusErr}>
                  {status.text}
                </div>
              )}
            </div>
          )}
        </aside>
      )}
    </>
  )
}
