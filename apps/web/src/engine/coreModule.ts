/** An instance of the core's WASM on the page's own thread, for work that is not audio. */

/** Past this, a load that hasn't settled is treated as failed. */
const LOAD_TIMEOUT_MS = 20_000

type EmscriptenFactory<M> = (opts: Record<string, unknown>) => Promise<M>

/**
 * Runs an Emscripten module factory with our own wasm bytes. The factory's
 * promise never settles if instantiation fails (the failure only reaches the
 * instantiateWasm callback), so this rejects on that failure, or after
 * `timeoutMs`, instead of leaving every caller waiting forever.
 */
export async function instantiateGuarded<M>(
  factory: EmscriptenFactory<M>,
  wasmBytes: ArrayBuffer,
  timeoutMs: number,
): Promise<M> {
  let failInstantiate: (e: unknown) => void = () => {}
  const instantiateFailed = new Promise<never>((_, reject) => {
    failInstantiate = reject
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('core WASM load timed out')), timeoutMs)
  })
  try {
    return await Promise.race([
      factory({
        instantiateWasm(
          imports: WebAssembly.Imports,
          success: (instance: WebAssembly.Instance) => void,
        ) {
          WebAssembly.instantiate(wasmBytes, imports).then(
            (r) => success(r.instance),
            (e) => failInstantiate(e),
          )
          return {}
        },
      }),
      instantiateFailed,
      timedOut,
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** A new instance each time, with memory of its own. Null when it cannot be loaded. */
export async function loadCoreModule<M>(): Promise<M | null> {
  if (typeof window === 'undefined' || typeof fetch !== 'function') return null
  try {
    const wasmBytes = await fetch('/wasm-core/openaxe_core.wasm').then((r) =>
      r.ok ? r.arrayBuffer() : Promise.reject(new Error(`wasm fetch ${r.status}`)),
    )
    const wasmJsUrl = '/wasm-core/' + 'openaxe_core.js'
    type GlueModule = { default: EmscriptenFactory<M> }
    // @ts-ignore - wasm-core is a generated Emscripten output, not a TS module
    const glue: GlueModule = await (import.meta.env.DEV
      ? Function('u', 'return import(u)')(wasmJsUrl)
      : import(/* @vite-ignore */ wasmJsUrl))
    return await instantiateGuarded(glue.default, wasmBytes, LOAD_TIMEOUT_MS)
  } catch (e) {
    console.warn('[coreModule] load failed', e)
    return null
  }
}
