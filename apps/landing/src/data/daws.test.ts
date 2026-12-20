import { describe, expect, it } from 'vitest'

import { LATEST } from './releases'
import { DAWS, OPENAXE_PLUGIN_FORMATS, FORMAT_LABEL } from './daws'
import { OS_ORDER, assetDescription, downloadMatrix } from '../lib/releases'

describe('DAWS', () => {
  it('has unique ids', () => {
    expect(new Set(DAWS.map((d) => d.id)).size).toBe(DAWS.length)
  })

  for (const daw of DAWS) {
    describe(daw.name, () => {
      it('lists formats the host loads and OpenAxe ships, on systems the host runs on', () => {
        for (const [os, formats] of Object.entries(daw.formats)) {
          expect(daw.hostOs).toContain(os)
          for (const format of formats ?? []) {
            expect(daw.hostFormats).toContain(format)
            expect(OPENAXE_PLUGIN_FORMATS[os as keyof typeof OPENAXE_PLUGIN_FORMATS]).toContain(
              format,
            )
          }
        }
      })

      it('leaves out nothing that would load', () => {
        for (const os of daw.hostOs) {
          const expected = OPENAXE_PLUGIN_FORMATS[os].filter((f) => daw.hostFormats.includes(f))
          expect([...(daw.formats[os] ?? [])].sort()).toEqual([...expected].sort())
        }
      })

      it('cites a doc for any status but "Should work"', () => {
        if (daw.status !== 'should-work') expect(daw.source?.href).toMatch(/^\/docs\//)
      })
    })
  }
})

describe('OPENAXE_PLUGIN_FORMATS', () => {
  it('matches what the download page says each bundle holds', () => {
    const described = (name: string) => assetDescription(name).split(' · ')
    const label = (os: 'mac' | 'win') => OPENAXE_PLUGIN_FORMATS[os].map((f) => FORMAT_LABEL[f])
    expect(described('openaxe-plugin-bundles-macos-v1.0.0.zip')).toEqual(label('mac'))
    expect(described('openaxe-plugin-bundles-windows-v1.0.0.zip')).toEqual(label('win'))
  })

  it('matches the latest release: a plugin bundle exactly where formats are listed', () => {
    if (!LATEST) return
    const matrix = downloadMatrix(LATEST)
    for (const os of OS_ORDER) {
      expect(matrix[os].plugin.length > 0).toBe(OPENAXE_PLUGIN_FORMATS[os].length > 0)
    }
  })
})
