import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { changedEffectIds } from '../../scripts/lib/shader-parity-attestation.mjs'
import { parseVerifierArgs } from '../../scripts/verify-shader-parity-attestations.mjs'

test('parity verification matches the Hub pin and shader sources by repository path', () => {
    const shader = 'shaders/effects/synth/noise/glsl/noise.glsl'
    const shared = 'shaders/shared/hash.glsl'
    const expected = ['hub.json', shader, shared]
    const absolute = expected.map(file => fileURLToPath(new URL('../../' + file, import.meta.url)))
    for (const args of [
        ['--files', './hub.json,./' + shader + ',shaders/effects/../shared/hash.glsl'],
        ['--files', '.\\hub.json,shaders\\effects\\synth\\noise\\glsl\\noise.glsl,shaders\\effects\\..\\shared\\hash.glsl'],
        ['--files=' + absolute.join(',')],
        ['--files', expected.join(',')],
    ]) {
        const { files } = parseVerifierArgs(args)
        assert.deepEqual(files, expected)
        assert.deepEqual(changedEffectIds(files), ['synth/noise'])
    }
})
