import { engineCompileError } from './wasmSimd'

let compiled: Promise<WebAssembly.Module> | null = null

async function compile(): Promise<WebAssembly.Module> {
  const response = await fetch('/wasm-core/openaxe_core.wasm')
  if (response.ok === false) throw new Error(`wasm fetch ${response.status}`)
  if (typeof WebAssembly.compileStreaming === 'function') {
    try {
      return await WebAssembly.compileStreaming(response.clone())
    } catch {
      // Fall through to the buffered path below.
    }
  }
  try {
    return await WebAssembly.compile(await response.arrayBuffer())
  } catch (cause) {
    throw engineCompileError(cause)
  }
}

/**
 * The core's WASM, downloaded and compiled once for the tuner, the rig and the tools that
 * run it on the page's own thread. A `WebAssembly.Module` holds no state, so each of them
 * makes its own instance from it, and it can be posted to the audio worklet, which may
 * have no fetch() of its own.
 *
 * `compileStreaming` compiles as the download arrives. It rejects when the host doesn't
 * send `application/wasm`, so the same response is buffered as a fallback.
 * A failed load is forgotten, so the next call tries again.
 */
export function loadCoreWasm(): Promise<WebAssembly.Module> {
  if (!compiled) {
    const loading = compile()
    compiled = loading
    loading.catch(() => {
      if (compiled === loading) compiled = null
    })
  }
  return compiled
}
