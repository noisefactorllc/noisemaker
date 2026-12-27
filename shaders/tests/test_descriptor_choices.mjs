import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { registerCatalogEffect } from '../../scripts/check-w25-particles.mjs'
import { compile, mergeIntoEnums, stdEnums } from '../src/index.js'

const root = fileURLToPath(new URL('../../', import.meta.url))
mergeIntoEnums(stdEnums)
await registerCatalogEffect(root, 'synth/noise', true)

function descriptor(expression, name, value) {
    const result = compile([
        'search synth',
        `let ${name} = ${value}`,
        `noise(scaleX: ${expression}, speed: ${name}).write(o0)`,
        'render(o0)'
    ].join('\n'))
    assert.deepEqual(result.diagnostics, [])
    const { scaleX, speed } = result.plans[0].chain[0].args
    assert.deepEqual(speed, { _varRef: name, value })
    return scaleX
}

for (const [expression, min, max] of [
    ['audio(low, 0.2, 0.8)', 0.2, 0.8],
    ['audio(band: low)', 0, 1]
]) {
    test(expression + ' keeps the low band when a let also names low', () => {
        const audio = descriptor(expression, 'low', 3)
        assert.equal(audio.type, 'Audio')
        assert.equal(audio.band, 0)
        assert.deepEqual([audio.min, audio.max], [min, max])
    })
}

for (const [expression, min, max] of [
    ['midi(1, velocity)', 0, 1],
    ['midi(channel: 1, mode: velocity)', 0, 1],
    ['midi(channel: 1, velocity, 0.2, 0.8)', 0.2, 0.8]
]) {
    test(expression + ' keeps velocity mode when a let also names velocity', () => {
        const midi = descriptor(expression, 'velocity', 0)
        assert.equal(midi.type, 'Midi')
        assert.equal(midi.channel, 1)
        assert.equal(midi.mode, 4)
        assert.deepEqual([midi.min, midi.max], [min, max])
    })
}
