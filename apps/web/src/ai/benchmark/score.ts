/** Checks a rig against what its prompt needs, as it would sound: scene by scene, path by path. */
import { GRID_COLS } from '../../engine/gridConfig'
import { presetFromJson, presetToJson } from '../../presets/presetIO'
import type { RigBlueprint } from '../blueprint'
import { compileBlueprintToPreset } from '../blueprintToPreset'
import type { Need, RigCase } from './cases'

export interface Check {
  what: string
  /** `gear`: the right blocks. `scenes`: heard where they should be. `paths`: the routing. */
  about: 'gear' | 'scenes' | 'paths' | 'valid'
  ok: boolean
}

interface HeardBlock {
  kind: string
  /** The gear on the channel the scene uses. */
  gear: string
  path: number | 'shared'
  heard: boolean
}

/** Every block of the rig as it is in each of its scenes. */
function sceneBlocks(blueprint: RigBlueprint) {
  const { preset, paths } = compileBlueprintToPreset(blueprint, [])
  const saved = presetFromJson(presetToJson(preset))
  const mixer = paths?.mixerId
  const scenes = blueprint.scenes.map((_, i): HeardBlock[] => {
    const states = saved.scenes![i]!.blocks
    return saved.blocks
      .filter((b) => b.id !== mixer)
      .map((block) => {
        const state = states[block.id]
        const path = paths?.paths.findIndex((p) => p.blocks.includes(block.id)) ?? -1
        const muted = path >= 0 && Number(states[mixer!]?.params[`in${path}_mute`] ?? 0) >= 0.5
        const written = blueprint.blocks.find((b) => b.id === block.id)!
        const queries = {
          ...(written.assetQuery && { A: written.assetQuery }),
          ...written.channelQueries,
        }
        // A channel the compiler added for a scene's settings has the gear of channel A.
        const letter = 'ABCD'[state?.channel ?? 0] as 'A' | 'B' | 'C' | 'D'
        return {
          kind: block.kind,
          gear: queries[letter] ?? queries.A ?? '',
          path: path >= 0 ? path + 1 : 'shared',
          heard: !state?.bypass && !muted,
        }
      })
  })
  const mix = saved.blocks.find((b) => b.id === mixer)?.params
  return {
    scenes,
    paths: paths?.paths.length ?? 0,
    levels: (paths?.paths ?? []).map((_, i) => Number(mix?.[`in${i}_level`] ?? 0)),
    columns: Math.max(...saved.blocks.map((b) => b.col)) + 1,
  }
}

function describe({ kinds, gear, path }: Need): string {
  const what = gear ? `${kinds[0]} ${gear.source}` : kinds[0]!
  return path === undefined ? what : `${what} on ${path === 'shared' ? 'no path' : `path ${path}`}`
}

/** One check for each thing a case asks for. A rig is right when all are ok. */
export function scoreRig(rigCase: RigCase, blueprint: RigBlueprint): Check[] {
  const checks: Check[] = []
  const check = (about: Check['about'], what: string, ok: boolean) =>
    checks.push({ about, what, ok })

  let rig: ReturnType<typeof sceneBlocks>
  try {
    rig = sceneBlocks(blueprint)
  } catch (err) {
    return [{ about: 'valid', what: `compiles: ${String(err)}`, ok: false }]
  }
  const { scenes, paths, levels, columns } = rig
  check('valid', 'fits the grid', columns <= GRID_COLS)

  if (rigCase.paths !== undefined) check('paths', `${rigCase.paths} paths`, paths === rigCase.paths)
  if (rigCase.scenes) {
    check('scenes', `${rigCase.scenes} scenes`, scenes.length >= rigCase.scenes)
  }
  if (rigCase.quietest) {
    const quiet = levels[rigCase.quietest - 1]
    const others = levels.filter((_, i) => i !== rigCase.quietest! - 1)
    check(
      'paths',
      `path ${rigCase.quietest} is the quietest`,
      quiet !== undefined && others.every((level) => level > quiet),
    )
  }

  for (const need of rigCase.needs) {
    const isIt = (b: HeardBlock) =>
      (need.kinds as readonly string[]).includes(b.kind) && (!need.gear || need.gear.test(b.gear))
    const found = scenes.flat().filter(isIt)
    check(
      'gear',
      describe({ kinds: need.kinds, ...(need.gear && { gear: need.gear }) }),
      found.length > 0,
    )
    if (need.path !== undefined) {
      check(
        'paths',
        describe(need),
        found.some((b) => b.path === need.path),
      )
    }
    const heardIn = (n: number) => scenes[n - 1]?.some((b) => isIt(b) && b.heard) ?? false
    if (need.on) {
      check('scenes', `${describe(need)}, heard in ${need.on.join()}`, need.on.every(heardIn))
    }
    if (need.off) {
      // Missing altogether is not the same as switched off.
      check(
        'scenes',
        `${describe(need)}, not heard in ${need.off.join()}`,
        found.length > 0 && !need.off.some(heardIn),
      )
    }
  }

  for (const kind of rigCase.without ?? []) {
    check('gear', `no ${kind}`, !scenes.flat().some((b) => b.kind === kind))
  }
  const stacked = scenes.some((blocks) => {
    const amps = blocks.filter((b) => b.heard && (b.kind === 'amp' || b.kind === 'amp-cab'))
    return new Set(amps.map((b) => b.path)).size < amps.length
  })
  check('gear', 'no amp into another amp', !stacked)
  return checks
}
