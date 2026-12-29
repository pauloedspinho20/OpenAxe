/**
 * Runs a scene written in plain GLSL under the WebGPU host.
 *
 * `WebGPURenderer` only takes TSL, on both of its backends. A scene built from
 * large hand-written shaders (ray marchers, fluid solvers) can instead draw
 * them unchanged with a private WebGL2 renderer; `present()` then copies that
 * frame onto the host's canvas, so sizing, recording and the frame loop work as
 * for any other scene. The copy stays on the GPU.
 *
 * Shaders draw display-ready sRGB to the private canvas.
 */
import * as THREE from 'three'
import {
  MeshBasicNodeMaterial,
  Mesh as HostMesh,
  Scene as HostScene,
  type WebGPURenderer,
} from 'three/webgpu'
import { hue, positionGeometry, texture, uniform, vec2, vec4 } from 'three/tsl'

/** One triangle that covers the screen. */
function screenTriangle(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry()
  g.setAttribute(
    'position',
    new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3),
  )
  return g
}

export class GlslStage {
  readonly gl: THREE.WebGLRenderer
  /** Shared by every fullscreen pass. */
  readonly triangle = screenTriangle()
  readonly camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1)
  width = 1
  height = 1

  private readonly host: WebGPURenderer
  private readonly passScene = new THREE.Scene()
  private readonly passMesh = new THREE.Mesh(this.triangle)
  private readonly hostScene = new HostScene()
  private readonly hostGeometry = screenTriangle()
  private readonly hostMaterial = new MeshBasicNodeMaterial()
  private readonly frameNode
  private readonly hueNode = uniform(0)
  private frame: THREE.CanvasTexture
  private shaderError: string | null = null
  private readonly owned = new Set<{ dispose(): void }>()
  private readonly compiling = new Set<Promise<unknown>>()

  /** Throws when the browser has no WebGL2. */
  constructor(host: WebGPURenderer, width: number, height: number) {
    this.host = host
    this.gl = new THREE.WebGLRenderer({
      canvas: document.createElement('canvas'),
      antialias: false,
      alpha: false,
      depth: false,
      stencil: false,
      powerPreference: 'high-performance',
    })
    this.gl.autoClear = false
    this.gl.setPixelRatio(1)
    this.gl.debug.onShaderError = (ctx, _program, vertex, fragment) => {
      const log = ctx.getShaderInfoLog(vertex) || ctx.getShaderInfoLog(fragment)
      this.shaderError ??= log?.split('\n')[0] || 'the program did not link'
      console.error('[visuals] GLSL error', log)
    }
    this.passMesh.frustumCulled = false
    this.passScene.add(this.passMesh)

    this.frame = this.makeFrame()
    const frameUv = vec2(positionGeometry.xy.mul(0.5).add(0.5))
    this.frameNode = texture(this.frame, frameUv)
    this.hostMaterial.vertexNode = vec4(positionGeometry.xy, 0, 1)
    this.hostMaterial.fragmentNode = vec4(hue(this.frameNode.rgb, this.hueNode), 1)
    this.hostMaterial.depthTest = false
    this.hostMaterial.depthWrite = false
    this.hostMaterial.toneMapped = false
    const mesh = new HostMesh(this.hostGeometry, this.hostMaterial)
    mesh.frustumCulled = false
    this.hostScene.add(mesh)

    this.resize(width, height)
  }

  private makeFrame() {
    const t = new THREE.CanvasTexture(this.gl.domElement)
    t.colorSpace = THREE.SRGBColorSpace
    t.generateMipmaps = false
    t.minFilter = THREE.LinearFilter
    t.magFilter = THREE.LinearFilter
    return t
  }

  resize(width: number, height: number) {
    const w = Math.max(1, Math.round(width))
    const h = Math.max(1, Math.round(height))
    if (w === this.width && h === this.height) return
    this.width = w
    this.height = h
    this.gl.setSize(w, h, false)
    // A GPU texture keeps the size it was created with, so it needs a new one.
    const old = this.frame
    this.frame = this.makeFrame()
    this.frameNode.value = this.frame
    old.dispose()
  }

  /** Hands a GPU resource to the stage, which frees it in `dispose()`. */
  own<T extends { dispose(): void }>(resource: T): T {
    this.owned.add(resource)
    return resource
  }

  /** Frees an owned resource early. */
  release(resource: { dispose(): void }) {
    if (this.owned.delete(resource)) resource.dispose()
  }

  /**
   * Draws a fullscreen material into a target, or the stage itself for null.
   * `layer`: the depth slice to draw, for a 3D target.
   */
  pass(material: THREE.Material, target: THREE.WebGLRenderTarget | null, layer = 0) {
    this.passMesh.material = material
    this.gl.setRenderTarget(target, layer)
    this.gl.render(this.passScene, this.camera)
  }

  /** Compiles fullscreen materials without blocking, where the browser can. */
  async compile(materials: readonly THREE.Material[]) {
    const scene = new THREE.Scene()
    for (const m of materials) scene.add(new THREE.Mesh(this.triangle, m))
    const job = this.gl.compileAsync(scene, this.camera)
    this.compiling.add(job)
    try {
      await job
    } finally {
      this.compiling.delete(job)
    }
  }

  /** Copies the finished frame to the host canvas. `hueTurns`: 1 = once round the colour wheel. */
  present(hueTurns = 0) {
    this.hueNode.value = hueTurns * Math.PI * 2
    this.frame.needsUpdate = true
    this.host.render(this.hostScene, this.camera)
  }

  /** Call after the first frame: shader errors only surface once a program is used. */
  assertShaders() {
    if (this.shaderError) throw new Error(`Shader failed to compile: ${this.shaderError}`)
  }

  dispose() {
    // three polls a compiling program until it is ready, and throws if it is
    // gone by then: let a pending compile finish first.
    if (this.compiling.size > 0) void Promise.allSettled(this.compiling).then(() => this.free())
    else this.free()
  }

  private free() {
    for (const r of this.owned) r.dispose()
    this.owned.clear()
    this.frame.dispose()
    this.hostGeometry.dispose()
    this.hostMaterial.dispose()
    this.triangle.dispose()
    this.gl.dispose()
    // Browsers cap live WebGL contexts, and a dropped canvas isn't freed at once.
    this.gl.forceContextLoss()
  }
}

/** Fullscreen GLSL3 material; `uniforms` is kept by reference, so passes can share it. */
export function passMaterial(
  vertexShader: string,
  fragmentShader: string,
  uniforms: Record<string, THREE.IUniform>,
  defines: Record<string, number> = {},
): THREE.RawShaderMaterial {
  return new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader,
    fragmentShader,
    uniforms,
    defines,
    depthTest: false,
    depthWrite: false,
    blending: THREE.NoBlending,
  })
}

/** Half-float colour target with no depth and no mipmaps. */
export function floatTarget(
  width: number,
  height: number,
  options: THREE.RenderTargetOptions = {},
): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
    stencilBuffer: false,
    generateMipmaps: false,
    ...options,
  })
}

/** A front/back pair for passes that read their own last output. */
export interface TargetPair {
  read: THREE.WebGLRenderTarget
  write: THREE.WebGLRenderTarget
}

export function swap(pair: TargetPair) {
  const { read } = pair
  pair.read = pair.write
  pair.write = read
}

/**
 * Where the pointer is over the host canvas, in -1..1 with y up. The host
 * reports moves but not leaving, which hover-driven scenes need.
 */
export class HoverPointer {
  x = 0
  y = 0
  inside = false
  private readonly canvas: HTMLCanvasElement
  readonly leave = () => {
    this.inside = false
  }

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    canvas.addEventListener('pointerleave', this.leave)
    window.addEventListener('blur', this.leave)
  }

  move(x: number, y: number) {
    this.x = (x / Math.max(1, this.canvas.clientWidth)) * 2 - 1
    this.y = 1 - (y / Math.max(1, this.canvas.clientHeight)) * 2
    this.inside = true
  }

  dispose() {
    this.canvas.removeEventListener('pointerleave', this.leave)
    window.removeEventListener('blur', this.leave)
  }
}
