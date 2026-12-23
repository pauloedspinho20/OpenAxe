// @vitest-environment jsdom
import { expect, it } from 'vitest'
import 'fake-indexeddb/auto'
import { useIOStore } from '../state/ioStore'
import { buildDataBundle, importDataBundle } from './dataBundle'

it('restores the audio input and output so that they survive the reload', async () => {
  const io = useIOStore.getState()
  io.setInputGain(0.5)
  io.setInputChannel('r')
  io.setOutputChannel('pair3-4')
  const bundle = await buildDataBundle()
  io.setInputGain(1)
  io.setInputChannel('l')
  io.setOutputChannel('stereo')

  await importDataBundle(bundle)
  await useIOStore.persist.rehydrate()
  expect(useIOStore.getState()).toMatchObject({
    inputGain: 0.5,
    inputChannel: 'r',
    outputChannel: 'pair3-4',
  })
})
