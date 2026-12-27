#!/usr/bin/env node
/**
 * Scans apps/landing for all media spots (existing screenshots/videos,
 * per-section doc coverage, and unillustrated pages) and merges them with
 * apps/landing/src/data/mediaManifest.json.
 *
 * Used both as a CLI audit tool (`pnpm --filter @openaxe/landing media:audit`)
 * and imported by apps/web's Vite dev middleware (`/__media-studio/spots`).
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_LANDING_DIR = path.resolve(__dirname, '..')
const DEFAULT_REPO_ROOT = path.resolve(DEFAULT_LANDING_DIR, '../..')

const MEDIA_EXT_RE = /\.(webp|png|jpe?g|avif|webm|mp4)$/i
const MD_IMAGE_RE = /!\[([^\]]*)\]\(([^)]+)\)/g
const FRONTMATTER_MEDIA_RE = /^\s*(?:screenshot|cover|video):\s*([^\s#]+)\s*$/gm
const ASTRO_IMPORT_RE =
  /import\s+\w+\s+from\s+['"]([^'"]*(?:assets\/screenshots|public\/media)[^'"]*)['"]/g
const DEMO_VIDEO_RE = /<(?:DemoVideo|video)\b[^>]*\bsrc=["']([^"']+)["']/g
const PUBLIC_MEDIA_LITERAL_RE = /['"](\/media\/[^'"]+\.(?:webm|mp4))['"]/g

async function walk(dir, filterFn) {
  const results = []
  if (!existsSync(dir)) return results
  const entries = await readdir(dir, { withFileTypes: true })
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await walk(full, filterFn)))
    } else if (!filterFn || filterFn(full)) {
      results.push(full)
    }
  }
  return results
}

function extractTitle(content, fallback) {
  const match = content.match(/^---\s*\n[\s\S]*?^title:\s*['"]?([^\n'"]+)['"]?/m)
  return match ? match[1].trim() : fallback
}

function classifyPageCategory(relPath) {
  if (relPath.startsWith('apps/landing/src/components/home/')) return 'home'
  if (relPath.startsWith('apps/landing/src/content/features/')) return 'features'
  if (relPath.startsWith('apps/landing/src/content/blog/')) return 'blog'
  if (relPath.startsWith('apps/landing/src/content/docs/effects/')) return 'docs-effects'
  if (relPath.startsWith('apps/landing/src/content/docs/')) return 'docs'
  return 'other'
}

function resolveRefPath(sourceFile, rawRef, repoRoot, landingDir) {
  const cleaned = rawRef.trim().replace(/^['"]|['"]$/g, '')
  if (cleaned.startsWith('/media/')) {
    return path.relative(repoRoot, path.join(landingDir, 'public', cleaned.slice(1)))
  }
  if (cleaned.startsWith('.')) {
    return path.relative(repoRoot, path.resolve(path.dirname(sourceFile), cleaned))
  }
  return null
}

function extractMediaFromText(text, sourceFile, repoRoot, landingDir) {
  const found = []
  for (const re of [MD_IMAGE_RE, DEMO_VIDEO_RE]) {
    re.lastIndex = 0
    let m
    while ((m = re.exec(text)) !== null) {
      const rawRef = re === MD_IMAGE_RE ? m[2] : m[1]
      if (!MEDIA_EXT_RE.test(rawRef)) continue
      const assetRel = resolveRefPath(sourceFile, rawRef, repoRoot, landingDir)?.replace(/\\/g, '/')
      if (assetRel && !found.includes(assetRel)) found.push(assetRel)
    }
  }
  return found
}

function parseDocSections(content, sourceFile, repoRoot, landingDir) {
  const body = content.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
  const lines = body.split(/\r?\n/)
  const sections = []
  let currentHeading = '(Intro)'
  let currentLines = []

  const flush = () => {
    const text = currentLines.join('\n')
    sections.push({
      heading: currentHeading,
      media: extractMediaFromText(text, sourceFile, repoRoot, landingDir),
    })
  }

  for (const line of lines) {
    const h2 = line.match(/^##\s+(.+?)\s*$/)
    if (h2) {
      flush()
      currentHeading = `## ${h2[1]}`
      currentLines = []
    } else {
      currentLines.push(line)
    }
  }
  flush()
  return sections
}

function extractFrontmatterField(content, field) {
  const fm = content.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  if (!fm) return null
  const re = new RegExp(`^${field}:\\s*(.+?)\\s*$`, 'm')
  const match = fm[1].match(re)
  if (!match) return null
  return match[1].trim().replace(/^['"]|['"]$/g, '')
}

async function statAsset(repoRoot, relFile) {
  if (!relFile) return { exists: false, sizeBytes: 0 }
  const abs = path.join(repoRoot, relFile)
  if (!existsSync(abs)) return { exists: false, sizeBytes: 0 }
  const info = await stat(abs)
  return { exists: true, sizeBytes: info.size }
}

const HOME_COMPONENT_META = {
  'Hero.astro': {
    id: 'home-hero',
    title: 'Hero — Rig Showcase',
    subtitle: 'Homepage · Hero.astro',
    recommendedFileName: 'home-hero',
  },
  'CaptureSteps.astro': {
    id: 'home-capture',
    title: 'Capture Steps',
    subtitle: 'Homepage · CaptureSteps.astro',
    recommendedFileName: 'home-capture',
  },
}

async function scanLandingSpots(repoRoot, landingDir, shotByFile, refsByAsset) {
  const spots = []

  const addSpot = async (spot) => {
    const { exists, sizeBytes } = await statAsset(repoRoot, spot.imageFile)
    const matchedShot = spot.imageFile ? shotByFile.get(spot.imageFile) : undefined
    const sharedFiles = spot.imageFile ? (refsByAsset.get(spot.imageFile) ?? []) : []
    spots.push({
      ...spot,
      shotId: matchedShot?.id ?? null,
      imageExists: exists,
      imageSizeBytes: sizeBytes,
      sharedRefs: sharedFiles,
    })
  }

  // 1. Homepage Astro components that import a screenshot (Hero.astro, CaptureSteps.astro, …)
  const homeDir = path.join(landingDir, 'src/components/home')
  const homeFiles = (await walk(homeDir, (f) => f.endsWith('.astro'))).sort()
  // Ensure Hero comes before CaptureSteps
  homeFiles.sort((a, b) => {
    const order = (p) => (p.endsWith('Hero.astro') ? 0 : p.endsWith('CaptureSteps.astro') ? 2 : 1)
    return order(a) - order(b) || a.localeCompare(b)
  })

  const homeSpotsAfterHero = []
  for (const file of homeFiles) {
    const content = await readFile(file, 'utf8')
    const imgMatch = content.match(
      /import\s+\w+\s+from\s+['"]([^'"]*assets\/screenshots\/[^'"]+)['"]/,
    )
    if (!imgMatch) continue
    const relFile = path.relative(repoRoot, file).replace(/\\/g, '/')
    const imageFile =
      resolveRefPath(file, imgMatch[1], repoRoot, landingDir)?.replace(/\\/g, '/') ?? null
    const videoMatch = content.match(
      /const\s+SECTION_VIDEO(?:\s*:\s*[^=]+)?\s*=\s*['"]([^'"]+)['"]/,
    )
    const altMatch = content.match(/<Picture[\s\S]*?\balt=["']([^"']+)["']/)
    const baseName = path.basename(file)
    const slug = baseName.replace(/\.astro$/, '').toLowerCase()
    const meta = HOME_COMPONENT_META[baseName] ?? {
      id: `home-${slug}`,
      title: baseName.replace(/\.astro$/, ''),
      subtitle: `Homepage · ${baseName}`,
      recommendedFileName: `home-${slug}`,
    }
    const entry = {
      id: meta.id,
      section: 'home',
      sectionLabel: 'Homepage',
      title: meta.title,
      subtitle: meta.subtitle,
      file: relFile,
      kind: 'home-astro',
      imageFile,
      videoUrl: videoMatch ? videoMatch[1] : null,
      alt: altMatch ? altMatch[1] : meta.title,
      recommendedFileName: meta.recommendedFileName,
      supportsVideo: true,
    }
    if (baseName === 'Hero.astro') {
      await addSpot(entry)
    } else {
      homeSpotsAfterHero.push(entry)
    }
  }

  // 2. Homepage 6-room showcase (apps/landing/src/data/rooms.ts — also used on /press)
  const roomsFile = path.join(landingDir, 'src/data/rooms.ts')
  if (existsSync(roomsFile)) {
    const roomsRel = path.relative(repoRoot, roomsFile).replace(/\\/g, '/')
    const content = await readFile(roomsFile, 'utf8')
    const importsByVar = new Map()
    const importRe = /import\s+(\w+)\s+from\s+['"]([^'"]*assets\/screenshots\/[^'"]+)['"]/g
    let im
    while ((im = importRe.exec(content)) !== null) {
      const resolved = resolveRefPath(roomsFile, im[2], repoRoot, landingDir)?.replace(/\\/g, '/')
      if (resolved) importsByVar.set(im[1], resolved)
    }
    const roomBlockRe = /\{\s*id:\s*'([^']+)'[\s\S]*?\}/g
    let rm
    while ((rm = roomBlockRe.exec(content)) !== null) {
      const block = rm[0]
      const roomId = rm[1]
      const name = block.match(/name:\s*'([^']+)'/)?.[1] ?? roomId
      const imageVar = block.match(/image:\s*(\w+)/)?.[1]
      const videoUrl = block.match(/video:\s*['"]([^'"]+)['"]/)?.[1] ?? null
      const alt = block.match(/alt:\s*'([^']+)'/)?.[1] ?? `${name} view in OpenAxe`
      await addSpot({
        id: `home-room-${roomId}`,
        section: 'home',
        sectionLabel: 'Homepage',
        title: `Rooms — ${name}`,
        subtitle: 'Homepage · 6-room showcase & Press kit',
        file: roomsRel,
        kind: 'home-room',
        roomId,
        imageFile: imageVar ? (importsByVar.get(imageVar) ?? null) : null,
        videoUrl,
        alt,
        recommendedFileName: `home-room-${roomId}`,
        supportsVideo: true,
      })
    }
  }

  for (const entry of homeSpotsAfterHero) {
    await addSpot(entry)
  }

  // 3. Feature pages (apps/landing/src/content/features/*.md)
  const featuresDir = path.join(landingDir, 'src/content/features')
  const featureFiles = await walk(featuresDir, (f) => /\.(md|mdx)$/.test(f))
  const parsedFeatures = []
  for (const file of featureFiles) {
    const content = await readFile(file, 'utf8')
    const relFile = path.relative(repoRoot, file).replace(/\\/g, '/')
    const slug = path.basename(file, path.extname(file))
    const order = Number(extractFrontmatterField(content, 'order') ?? 999)
    const name = extractFrontmatterField(content, 'name') ?? slug
    const title = extractFrontmatterField(content, 'title') ?? name
    const screenshotRef = extractFrontmatterField(content, 'screenshot')
    const screenshotAlt = extractFrontmatterField(content, 'screenshotAlt') ?? title
    const videoUrl = extractFrontmatterField(content, 'video')
    const imageFile = screenshotRef
      ? (resolveRefPath(file, screenshotRef, repoRoot, landingDir)?.replace(/\\/g, '/') ?? null)
      : null
    parsedFeatures.push({
      order,
      spot: {
        id: `feature-${slug}`,
        section: 'features',
        sectionLabel: 'Features',
        title: `${name} — Feature Hero`,
        subtitle: `features/${path.basename(file)}`,
        file: relFile,
        kind: 'feature-frontmatter',
        imageFile,
        videoUrl,
        alt: screenshotAlt,
        recommendedFileName: `feature-${slug}`,
        supportsVideo: true,
      },
    })
  }
  parsedFeatures.sort((a, b) => a.order - b.order)
  for (const item of parsedFeatures) {
    await addSpot(item.spot)
  }

  // 4. Blog posts (apps/landing/src/content/blog/*.{md,mdx})
  const blogDir = path.join(landingDir, 'src/content/blog')
  const blogFiles = (await walk(blogDir, (f) => /\.(md|mdx)$/.test(f))).sort().reverse()
  for (const file of blogFiles) {
    const content = await readFile(file, 'utf8')
    const relFile = path.relative(repoRoot, file).replace(/\\/g, '/')
    const slug = path.basename(file, path.extname(file))
    const title = extractFrontmatterField(content, 'title') ?? slug
    const coverRef = extractFrontmatterField(content, 'cover')
    const coverAlt = extractFrontmatterField(content, 'coverAlt') ?? title
    const imageFile = coverRef
      ? (resolveRefPath(file, coverRef, repoRoot, landingDir)?.replace(/\\/g, '/') ?? null)
      : null
    await addSpot({
      id: `blog-${slug}`,
      section: 'blog',
      sectionLabel: 'Blog',
      title: `${title} — Cover`,
      subtitle: `blog/${path.basename(file)}`,
      file: relFile,
      kind: 'blog-frontmatter',
      imageFile,
      videoUrl: null,
      alt: coverAlt,
      recommendedFileName: `blog-${slug}`,
      supportsVideo: false,
    })
  }

  return spots
}

/**
 * Scan apps/landing and return a structured catalog of manifest shots,
 * landing spots (homepage, features, blog), discovered media files,
 * per-section doc pages, and unillustrated pages.
 */
export async function scanMediaSpots(repoRoot = DEFAULT_REPO_ROOT) {
  const landingDir = path.join(repoRoot, 'apps/landing')
  const manifestPath = path.join(landingDir, 'src/data/mediaManifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))

  const scanRoots = [
    path.join(landingDir, 'src/content/docs'),
    path.join(landingDir, 'src/content/features'),
    path.join(landingDir, 'src/content/blog'),
    path.join(landingDir, 'src/components/home'),
    path.join(landingDir, 'src/data'),
  ]

  const refsByAsset = new Map()
  const unillustratedPages = []
  const docPages = []

  for (const root of scanRoots) {
    const files = await walk(root, (f) => /\.(md|mdx|astro|ts)$/.test(f) && !f.endsWith('.test.ts'))
    for (const file of files) {
      const relFile = path.relative(repoRoot, file).replace(/\\/g, '/')
      if (relFile.startsWith('apps/landing/src/content/docs/dev/')) continue

      const content = await readFile(file, 'utf8')
      const foundAssets = []

      for (const re of [
        MD_IMAGE_RE,
        FRONTMATTER_MEDIA_RE,
        ASTRO_IMPORT_RE,
        DEMO_VIDEO_RE,
        PUBLIC_MEDIA_LITERAL_RE,
      ]) {
        re.lastIndex = 0
        let m
        while ((m = re.exec(content)) !== null) {
          const rawRef = re === MD_IMAGE_RE ? m[2] : m[1]
          if (!MEDIA_EXT_RE.test(rawRef)) continue
          const assetRel = resolveRefPath(file, rawRef, repoRoot, landingDir)?.replace(/\\/g, '/')
          if (!assetRel) continue
          if (!foundAssets.includes(assetRel)) foundAssets.push(assetRel)
          const list = refsByAsset.get(assetRel) ?? []
          if (!list.includes(relFile)) list.push(relFile)
          refsByAsset.set(assetRel, list)
        }
      }

      const isContentPage =
        /\.(md|mdx)$/.test(relFile) &&
        !relFile.endsWith('/index.mdx') &&
        !relFile.includes('/help/') &&
        !relFile.endsWith('/shortcuts.md')

      if (relFile.startsWith('apps/landing/src/content/docs/') && /\.(md|mdx)$/.test(relFile)) {
        const sections = parseDocSections(content, file, repoRoot, landingDir)
        docPages.push({
          file: relFile,
          title: extractTitle(content, path.basename(relFile, path.extname(relFile))),
          category: classifyPageCategory(relFile),
          totalMedia: foundAssets.length,
          sections,
        })
      }

      if (isContentPage && foundAssets.length === 0) {
        unillustratedPages.push({
          file: relFile,
          title: extractTitle(content, path.basename(relFile, path.extname(relFile))),
          category: classifyPageCategory(relFile),
        })
      }
    }
  }

  const shots = await Promise.all(
    manifest.shots.map(async (shot) => {
      const absPath = path.join(repoRoot, shot.file)
      let exists = false
      let sizeBytes = 0
      if (existsSync(absPath)) {
        exists = true
        const info = await stat(absPath)
        sizeBytes = info.size
      }
      const discoveredRefs = refsByAsset.get(shot.file) ?? []
      return {
        ...shot,
        exists,
        sizeBytes,
        discoveredRefs,
      }
    }),
  )

  const mediaDir = path.join(landingDir, 'public/media')
  const videoFiles = await walk(mediaDir, (f) => /\.(webm|mp4)$/i.test(f))
  const videos = await Promise.all(
    videoFiles.map(async (abs) => {
      const rel = path.relative(repoRoot, abs).replace(/\\/g, '/')
      const info = await stat(abs)
      return {
        file: rel,
        publicUrl: `/media/${path.basename(abs)}`,
        sizeBytes: info.size,
        discoveredRefs: refsByAsset.get(rel) ?? [],
      }
    }),
  )

  const shotByFile = new Map(shots.map((s) => [s.file, s]))
  const landingSpots = await scanLandingSpots(repoRoot, landingDir, shotByFile, refsByAsset)

  const totalSections = docPages.reduce((sum, p) => sum + p.sections.length, 0)
  const illustratedSections = docPages.reduce(
    (sum, p) => sum + p.sections.filter((s) => s.media.length > 0).length,
    0,
  )

  return {
    generatedAt: new Date().toISOString(),
    shots,
    landingSpots,
    videos,
    docPages,
    unillustratedPages,
    summary: {
      totalShots: shots.length,
      existingShots: shots.filter((s) => s.exists).length,
      missingShots: shots.filter((s) => !s.exists).length,
      landingSpotsCount: landingSpots.length,
      totalVideos: videos.length,
      unillustratedCount: unillustratedPages.length,
      illustratedSections,
      totalSections,
    },
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = await scanMediaSpots()
  console.log(
    `Media audit: ${report.summary.existingShots}/${report.summary.totalShots} manifest shots exist, ` +
      `${report.summary.missingShots} missing, ${report.summary.landingSpotsCount} landing spots, ` +
      `${report.summary.totalVideos} videos, ` +
      `${report.summary.illustratedSections}/${report.summary.totalSections} doc sections illustrated, ` +
      `${report.summary.unillustratedCount} unillustrated pages.`,
  )
  const missing = report.shots.filter((s) => !s.exists)
  if (missing.length > 0) {
    console.log('\nMissing manifest shots:')
    for (const s of missing) {
      console.log(`  - ${s.id} (${s.scope}, ${s.group}) -> ${s.file}`)
    }
  }
  if (report.unillustratedPages.length > 0) {
    console.log('\nUnillustrated content pages:')
    for (const p of report.unillustratedPages) {
      console.log(`  - [${p.category}] ${p.title} (${p.file})`)
    }
  }
}
