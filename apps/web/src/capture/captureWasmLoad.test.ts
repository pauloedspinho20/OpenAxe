// @vitest-environment node
import { describe, expect, it } from 'vitest'

import { instantiateGuarded } from '../engine/coreModule'

/** Like an Emscripten factory: calls instantiateWasm and resolves only via `success`. */
function fakeFactory(onReady: () => void) {
  return (opts: Record<string, unknown>) =>
    new Promise<{ ok: true }>((resolve) => {
      const instantiateWasm = opts.instantiateWasm as (
        imports: WebAssembly.Imports,
        success: (i: WebAssembly.Instance) => void,
      ) => unknown
      instantiateWasm({}, () => {
        onReady()
        resolve({ ok: true })
      })
    })
}

// The smallest valid module: magic + version.
const VALID_WASM = new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]))
// Imports a function that the fake factory does not provide.
const NEEDS_IMPORT = new WebAssembly.Module(
  new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 97, 1, 98, 0, 0]),
)

describe('instantiateGuarded', () => {
  it('rejects when instantiation fails instead of hanging', async () => {
    await expect(
      instantiateGuarded(
        fakeFactory(() => {}),
        NEEDS_IMPORT,
        60000,
      ),
    ).rejects.toThrow()
  })

  it('rejects after the timeout when the factory never settles', async () => {
    const never = () => new Promise<never>(() => {})
    await expect(instantiateGuarded(never, VALID_WASM, 20)).rejects.toThrow(/timed out/)
  })

  it('resolves with the module on success', async () => {
    let ready = false
    const mod = await instantiateGuarded(
      fakeFactory(() => (ready = true)),
      VALID_WASM,
      60000,
    )
    expect(mod).toEqual({ ok: true })
    expect(ready).toBe(true)
  })
})
