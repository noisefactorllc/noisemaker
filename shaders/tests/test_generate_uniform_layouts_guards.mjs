import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    EFFECTS_ROOT,
    findAllEffects,
    parseUniformLayout,
    processEffect,
} from '../scripts/generate_uniform_layouts.js'

test('generate_uniform_layouts resolves real shaders/effects root and finds catalog effects without executing CLI on import', () => {
    assert.equal(fs.existsSync(EFFECTS_ROOT), true)
    assert.equal(EFFECTS_ROOT.endsWith(path.join('shaders', 'effects')), true)
    const effects = findAllEffects()
    assert.ok(effects.includes('synth/noise'))
})

test('parseUniformLayout strips WGSL line and block comments and guards non-string input', () => {
    assert.deepEqual(parseUniformLayout(null), {})
    const wgsl = `
        // let ghost = uniforms.data[0].x;
        /* let blockGhost: vec4<f32> = uniforms.data[1]; */
        let realVal = uniforms.data[2].xy;
        let fullVec: vec4<f32> = uniforms.data[3];
    `
    assert.deepEqual(parseUniformLayout(wgsl), {
        realVal: { slot: 2, components: 'xy' },
        fullVec: { slot: 3, components: 'xyzw' },
    })
})

test('processEffect rejects traversal or malformed effect IDs and parses valid temp WGSL layouts', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-uniform-layouts-'))
    try {
        assert.equal(processEffect('../escape/evil', tmp), null)
        assert.equal(processEffect('missingSlash', tmp), null)
        assert.equal(processEffect(null, tmp), null)

        const wgslDir = path.join(tmp, 'testNs', 'testFx', 'wgsl')
        fs.mkdirSync(wgslDir, { recursive: true })
        fs.writeFileSync(path.join(wgslDir, 'passA.wgsl'), 'let speed = uniforms.data[0].x;\n')
        const res = processEffect('testNs/testFx', tmp)
        assert.ok(res)
        assert.deepEqual(res.programs.passA, { speed: { slot: 0, components: 'x' } })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
