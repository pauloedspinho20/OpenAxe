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

/**
 * Scan apps/landing and return a structured catalog of manifest shots,
 * discovered media files, per-section doc pages, and unillustrated pages.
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

      for (const re of [MD_IMAGE_RE, FRONTMATTER_MEDIA_RE, ASTRO_IMPORT_RE, DEMO_VIDEO_RE]) {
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

  const totalSections = docPages.reduce((sum, p) => sum + p.sections.length, 0)
  const illustratedSections = docPages.reduce(
    (sum, p) => sum + p.sections.filter((s) => s.media.length > 0).length,
    0,
  )

  return {
    generatedAt: new Date().toISOString(),
    shots,
    videos,
    docPages,
    unillustratedPages,
    summary: {
      totalShots: shots.length,
      existingShots: shots.filter((s) => s.exists).length,
      missingShots: shots.filter((s) => !s.exists).length,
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
      `${report.summary.missingShots} missing, ${report.summary.totalVideos} videos, ` +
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
