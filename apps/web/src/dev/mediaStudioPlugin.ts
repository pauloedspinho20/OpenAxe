import { existsSync } from 'node:fs'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Plugin } from 'vite'

interface SaveImageBody {
  dataBase64: string
  targetFile: string
  quality?: number
  maxWidth?: number
}

interface SaveVideoBody {
  dataBase64: string
  targetFile: string
}

interface InsertSpotBody {
  pageFile: string
  assetFile: string
  mediaType: 'image' | 'video'
  alt: string
  label?: string
  sectionHeading?: string
  mode?: 'append' | 'replace'
}

interface ApplyVideoBody {
  shotId: string
  videoUrl: string
  spotFiles: string[]
  label?: string
}

const MIME_BY_EXT: Record<string, string> = {
  '.webp': 'image/webp',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.avif': 'image/avif',
  '.webm': 'video/webm',
  '.mp4': 'video/mp4',
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

async function readJsonBody<T>(req: IncomingMessage, maxBytes = 60 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw new Error(`Payload exceeds ${Math.round(maxBytes / (1024 * 1024))} MB limit`)
    }
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf8')
  return JSON.parse(raw) as T
}

function assertInside(baseDir: string, targetPath: string): string {
  const resolvedBase = path.resolve(baseDir)
  const resolvedTarget = path.resolve(targetPath)
  if (resolvedTarget !== resolvedBase && !resolvedTarget.startsWith(resolvedBase + path.sep)) {
    throw new Error(`Path escapes allowed directory: ${targetPath}`)
  }
  return resolvedTarget
}

interface SharpPipeline {
  resize(options: { width?: number; withoutEnlargement?: boolean }): SharpPipeline
  png(options: { compressionLevel?: number }): SharpPipeline
  webp(options: { quality?: number; effort?: number }): SharpPipeline
  toBuffer(): Promise<Buffer>
  metadata(): Promise<{ width?: number; height?: number }>
}

type SharpFactory = (input: Buffer) => SharpPipeline

async function loadSharp(repoRoot: string): Promise<SharpFactory> {
  const sharpPath = path.join(repoRoot, 'apps/landing/node_modules/sharp/lib/index.js')
  const mod = await import(pathToFileURL(sharpPath).href)
  return mod.default as SharpFactory
}

async function loadSpotScanner(repoRoot: string) {
  const scannerPath = path.join(repoRoot, 'apps/landing/scripts/scan-media-spots.mjs')
  const mod = await import(`${pathToFileURL(scannerPath).href}?t=${Date.now()}`)
  return mod.scanMediaSpots as (root: string) => Promise<unknown>
}

function insertAfterFrontmatter(source: string, snippet: string): string {
  const fmMatch = source.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
  if (!fmMatch) {
    return `${snippet}\n\n${source}`
  }
  const endIdx = fmMatch[0].length
  const rest = source.slice(endIdx)
  // Preserve MDX import lines immediately after frontmatter
  const importBlockMatch = rest.match(/^(\s*import\s+[^\n]+\n)+/)
  const insertAt = endIdx + (importBlockMatch ? importBlockMatch[0].length : 0)
  const before = source.slice(0, insertAt).replace(/\n*$/, '\n\n')
  const after = source.slice(insertAt).replace(/^\n*/, '')
  return `${before}${snippet}\n\n${after}`
}

const ANY_MEDIA_TAG_RE =
  /!\[[^\]]*\]\([^)]+\)|<(?:DemoVideo|video)\b[^>]*\bsrc=["']\/media\/[^"']+["'][^>]*>(?:<\/video>)?/

function insertOrReplaceInSection(
  source: string,
  snippet: string,
  sectionHeading?: string,
  mode: 'append' | 'replace' = 'append',
): string {
  if (!sectionHeading || sectionHeading === '(Intro)') {
    if (mode === 'replace') {
      const fmMatch = source.match(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/)
      const start = fmMatch ? fmMatch[0].length : 0
      const nextH2 = source.slice(start).search(/^##\s+/m)
      const end = nextH2 >= 0 ? start + nextH2 : source.length
      const intro = source.slice(start, end)
      if (ANY_MEDIA_TAG_RE.test(intro)) {
        return source.slice(0, start) + intro.replace(ANY_MEDIA_TAG_RE, snippet) + source.slice(end)
      }
    }
    return insertAfterFrontmatter(source, snippet)
  }

  const escapedHeading = sectionHeading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const headingMatch = source.match(new RegExp(`^${escapedHeading}\\s*$`, 'm'))
  if (!headingMatch || headingMatch.index === undefined) {
    return insertAfterFrontmatter(source, snippet)
  }

  const headingEnd = headingMatch.index + headingMatch[0].length
  const rest = source.slice(headingEnd)
  const nextH2Offset = rest.search(/\r?\n##\s+/)
  const sectionEnd = nextH2Offset >= 0 ? headingEnd + nextH2Offset : source.length
  const sectionBody = source.slice(headingEnd, sectionEnd)

  if (mode === 'replace' && ANY_MEDIA_TAG_RE.test(sectionBody)) {
    return (
      source.slice(0, headingEnd) +
      sectionBody.replace(ANY_MEDIA_TAG_RE, snippet) +
      source.slice(sectionEnd)
    )
  }

  const trimmedBody = sectionBody.replace(/^\r?\n*/, '')
  return `${source.slice(0, headingEnd)}\n\n${snippet}\n\n${trimmedBody}${source.slice(sectionEnd)}`
}

function applyVideoToContentFile(
  source: string,
  absPage: string,
  landingDir: string,
  shotId: string,
  videoUrl: string,
  label: string,
): string {
  const relFromContent = path
    .relative(path.join(landingDir, 'src/content'), absPage)
    .replace(/\\/g, '/')

  // 1. Feature pages (frontmatter `screenshot:` + optional `video:`)
  if (relFromContent.startsWith('features/')) {
    if (/^video:\s*.+$/m.test(source)) {
      return source.replace(/^video:\s*.+$/m, `video: ${videoUrl}`)
    }
    return source.replace(/^(screenshot:\s*.+)$/m, `$1\nvideo: ${videoUrl}`)
  }

  // 2. Docs (.mdx or .md) — replace the matching markdown image or update existing video
  const escaped = shotId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const imgRe = new RegExp(`!\\[[^\\]]*\\]\\([^)]*\\/${escaped}\\.webp\\)`)
  const existingVideoRe =
    /<(?:DemoVideo|video)\b[^>]*\bsrc=["']\/media\/[^"']+["'][^>]*>(?:<\/video>)?/

  if (absPage.endsWith('.mdx')) {
    const relImport = path
      .relative(path.dirname(absPage), path.join(landingDir, 'src/components/DemoVideo.astro'))
      .replace(/\\/g, '/')
    const importLine = `import DemoVideo from '${relImport.startsWith('.') ? relImport : `./${relImport}`}'`
    const tag = `<DemoVideo src="${videoUrl}" label="${label.replace(/"/g, '&quot;')}" />`
    let next = source
    if (!next.includes('DemoVideo.astro')) {
      next = insertAfterFrontmatter(next, importLine)
    }
    if (imgRe.test(next)) return next.replace(imgRe, tag)
    if (existingVideoRe.test(next)) return next.replace(existingVideoRe, tag)
    return insertAfterFrontmatter(next, tag)
  }

  const tag = `<video src="${videoUrl}" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>`
  if (imgRe.test(source)) return source.replace(imgRe, tag)
  if (existingVideoRe.test(source)) return source.replace(existingVideoRe, tag)
  return insertAfterFrontmatter(source, tag)
}

/**
 * Dev-only Vite middleware powering the in-app Media Capture Studio.
 * Runs exclusively during `vite` dev server (`apply: 'serve'`) and never
 * ships in production, desktop, or plugin builds.
 */
export function mediaStudioPlugin(repoRoot: string): Plugin {
  const landingDir = path.join(repoRoot, 'apps/landing')
  const screenshotsDir = path.join(landingDir, 'src/assets/screenshots')
  const publicMediaDir = path.join(landingDir, 'public/media')
  const contentDir = path.join(landingDir, 'src/content')

  return {
    name: 'openaxe-media-studio',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const rawUrl = req.url ?? ''
        if (!rawUrl.startsWith('/__media-studio/')) return next()

        const parsed = new URL(rawUrl, 'http://localhost')
        const pathname = parsed.pathname

        try {
          if (req.method === 'GET' && pathname === '/__media-studio/spots') {
            const scanMediaSpots = await loadSpotScanner(repoRoot)
            const report = await scanMediaSpots(repoRoot)
            sendJson(res, 200, report)
            return
          }

          if (req.method === 'GET' && pathname === '/__media-studio/asset') {
            const relPath = parsed.searchParams.get('path') ?? ''
            if (!relPath) {
              sendJson(res, 400, { error: 'Missing path parameter' })
              return
            }
            const abs = assertInside(landingDir, path.join(repoRoot, relPath))
            if (!existsSync(abs)) {
              sendJson(res, 404, { error: 'Asset not found' })
              return
            }
            const ext = path.extname(abs).toLowerCase()
            res.statusCode = 200
            res.setHeader('Content-Type', MIME_BY_EXT[ext] ?? 'application/octet-stream')
            res.setHeader('Cache-Control', 'no-store')
            res.end(await readFile(abs))
            return
          }

          if (req.method === 'POST' && pathname === '/__media-studio/save-image') {
            const body = await readJsonBody<SaveImageBody>(req)
            if (!body.dataBase64 || !body.targetFile) {
              sendJson(res, 400, { error: 'Missing dataBase64 or targetFile' })
              return
            }
            const absTarget = assertInside(screenshotsDir, path.join(repoRoot, body.targetFile))
            await mkdir(path.dirname(absTarget), { recursive: true })

            const rawBuffer = Buffer.from(
              body.dataBase64.replace(/^data:.*?;base64,/, ''),
              'base64',
            )
            const sharp = await loadSharp(repoRoot)
            let pipeline = sharp(rawBuffer)
            if (body.maxWidth && body.maxWidth > 0) {
              pipeline = pipeline.resize({ width: body.maxWidth, withoutEnlargement: true })
            }
            const ext = path.extname(absTarget).toLowerCase()
            const quality = Math.min(100, Math.max(40, body.quality ?? 90))
            const outputBuffer =
              ext === '.png'
                ? await pipeline.png({ compressionLevel: 9 }).toBuffer()
                : await pipeline.webp({ quality, effort: 5 }).toBuffer()

            await writeFile(absTarget, outputBuffer)
            const meta = await sharp(outputBuffer).metadata()
            sendJson(res, 200, {
              ok: true,
              file: path.relative(repoRoot, absTarget).replace(/\\/g, '/'),
              sizeBytes: outputBuffer.length,
              width: meta.width ?? 0,
              height: meta.height ?? 0,
            })
            return
          }

          if (req.method === 'POST' && pathname === '/__media-studio/save-video') {
            const body = await readJsonBody<SaveVideoBody>(req)
            if (!body.dataBase64 || !body.targetFile) {
              sendJson(res, 400, { error: 'Missing dataBase64 or targetFile' })
              return
            }
            const absTarget = assertInside(publicMediaDir, path.join(repoRoot, body.targetFile))
            await mkdir(path.dirname(absTarget), { recursive: true })
            const rawBuffer = Buffer.from(
              body.dataBase64.replace(/^data:.*?;base64,/, ''),
              'base64',
            )
            await writeFile(absTarget, rawBuffer)
            const info = await stat(absTarget)
            sendJson(res, 200, {
              ok: true,
              file: path.relative(repoRoot, absTarget).replace(/\\/g, '/'),
              publicUrl: `/media/${path.basename(absTarget)}`,
              sizeBytes: info.size,
            })
            return
          }

          if (req.method === 'POST' && pathname === '/__media-studio/insert-spot') {
            const body = await readJsonBody<InsertSpotBody>(req)
            if (!body.pageFile || !body.assetFile || !body.alt) {
              sendJson(res, 400, { error: 'Missing pageFile, assetFile, or alt' })
              return
            }
            const absPage = assertInside(contentDir, path.join(repoRoot, body.pageFile))
            if (!existsSync(absPage)) {
              sendJson(res, 404, { error: `Page not found: ${body.pageFile}` })
              return
            }
            const original = await readFile(absPage, 'utf8')
            let snippet = ''
            let updated = original

            if (body.mediaType === 'video') {
              const publicUrl = body.assetFile.startsWith('/media/')
                ? body.assetFile
                : `/media/${path.basename(body.assetFile)}`
              if (absPage.endsWith('.mdx')) {
                const relImport = path
                  .relative(
                    path.dirname(absPage),
                    path.join(landingDir, 'src/components/DemoVideo.astro'),
                  )
                  .replace(/\\/g, '/')
                const importLine = `import DemoVideo from '${relImport.startsWith('.') ? relImport : `./${relImport}`}'`
                const needsImport = !original.includes('DemoVideo.astro')
                snippet = `<DemoVideo src="${publicUrl}" label="${(body.label ?? body.alt).replace(/"/g, '&quot;')}" />`
                const withImport = needsImport
                  ? insertAfterFrontmatter(original, importLine)
                  : original
                updated = insertOrReplaceInSection(
                  withImport,
                  snippet,
                  body.sectionHeading,
                  body.mode ?? 'append',
                )
              } else {
                snippet = `<video src="${publicUrl}" autoplay muted loop controls playsinline style="width: 100%; border-radius: 8px;"></video>`
                updated = insertOrReplaceInSection(
                  original,
                  snippet,
                  body.sectionHeading,
                  body.mode ?? 'append',
                )
              }
            } else {
              const absAsset = assertInside(screenshotsDir, path.join(repoRoot, body.assetFile))
              const relAsset = path.relative(path.dirname(absPage), absAsset).replace(/\\/g, '/')
              snippet = `![${body.alt}](${relAsset.startsWith('.') ? relAsset : `./${relAsset}`})`
              updated = insertOrReplaceInSection(
                original,
                snippet,
                body.sectionHeading,
                body.mode ?? 'append',
              )
            }

            await writeFile(absPage, updated, 'utf8')
            sendJson(res, 200, {
              ok: true,
              pageFile: body.pageFile,
              snippet,
            })
            return
          }

          if (req.method === 'POST' && pathname === '/__media-studio/apply-video') {
            const body = await readJsonBody<ApplyVideoBody>(req)
            if (!body.shotId || !body.videoUrl || !Array.isArray(body.spotFiles)) {
              sendJson(res, 400, { error: 'Missing shotId, videoUrl, or spotFiles' })
              return
            }
            const updatedFiles: string[] = []
            for (const relFile of body.spotFiles) {
              const absPage = assertInside(contentDir, path.join(repoRoot, relFile))
              if (!existsSync(absPage)) continue
              const original = await readFile(absPage, 'utf8')
              const next = applyVideoToContentFile(
                original,
                absPage,
                landingDir,
                body.shotId,
                body.videoUrl,
                body.label ?? body.shotId,
              )
              if (next !== original) {
                await writeFile(absPage, next, 'utf8')
                updatedFiles.push(relFile)
              }
            }
            sendJson(res, 200, { ok: true, updatedFiles })
            return
          }

          sendJson(res, 404, { error: `Unknown media-studio route: ${pathname}` })
        } catch (err) {
          sendJson(res, 500, {
            error: err instanceof Error ? err.message : String(err),
          })
        }
      })
    },
  }
}
