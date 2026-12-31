import { describe, expect, it } from 'vitest'
import { readDesignStep, type DesignStep } from './designProgress'

const reply = JSON.stringify({
  name: 'Bass, "split" {three} ways',
  paths: [{ name: 'Clean' }, { name: 'Dirt' }],
  blocks: [
    { id: 'gate', kind: 'noise-gate', params: { threshold: -50 } },
    { id: 'dg', kind: 'pedal', path: 2, assetQuery: 'Darkglass B7K' },
  ],
  scenes: [
    { name: 'Full', on: ['gate', 'dg'] },
    { name: 'Clean', on: ['gate'], paths: [1] },
  ],
})

describe('readDesignStep', () => {
  it('reports each block and scene once it is written, whatever the reply is cut at', () => {
    const steps: DesignStep[] = []
    for (let end = 0; end <= reply.length; end++) {
      const step = readDesignStep(reply.slice(0, end))
      if (step && JSON.stringify(step) !== JSON.stringify(steps.at(-1))) steps.push(step)
    }
    expect(steps).toEqual([
      { type: 'block', kind: 'noise-gate' },
      { type: 'block', kind: 'pedal', gear: 'Darkglass B7K', path: 2 },
      { type: 'scene', number: 1, name: 'Full' },
      { type: 'scene', number: 2, name: 'Clean' },
    ])
  })

  it('has nothing to say about text that is not a rig', () => {
    expect(readDesignStep('Here you go:')).toBeNull()
    expect(readDesignStep('{"blocks": 5, "scenes": null}')).toBeNull()
  })
})
