import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { hasFloatHash } from '../../scripts/lib/w25-waves.mjs'
import { Effect } from '../src/runtime/effect.js'
import { EffectHarness } from './harness_effect.js'
import Fibers from '../effects/filter/fibers/definition.js'
import Scratches from '../effects/filter/scratches/definition.js'
import StrayHair from '../effects/filter/strayHair/definition.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

console.log('Testing GPU Overlay Effects (fibers, scratches, strayHair)')
console.log('='.repeat(60))

const CASES = [
    {
        name: 'Fibers',
        effect: Fibers,
        program: 'fibers',
        globals: {
            density: { type: 'float', default: 0.5, min: 0, max: 1 },
            seed: { type: 'int', default: 1, min: 1, max: 100 },
            alpha: { type: 'float', default: 0.5, min: 0, max: 1 },
        },
    },
    {
        name: 'Scratches',
        effect: Scratches,
        program: 'scratches',
        globals: {
            density: { type: 'float', default: 0.3, min: 0, max: 1 },
            alpha: { type: 'float', default: 0.75, min: 0, max: 1 },
            seed: { type: 'int', default: 1, min: 1, max: 100 },
        },
    },
    {
        name: 'StrayHair',
        effect: StrayHair,
        program: 'strayHair',
        globals: {
            density: { type: 'float', default: 0.5, min: 0, max: 1 },
            seed: { type: 'int', default: 1, min: 1, max: 100 },
            alpha: { type: 'float', default: 0.5, min: 0, max: 1 },
        },
    },
]

for (const { name, effect, program, globals } of CASES) {
    const harness = new EffectHarness(effect)
    harness.validate()
    harness.mount()
    harness.update(0.1)

    assert.equal(effect.tiling, 'exact', `${name}: must declare tiling: "exact"`)
    assert.equal(effect.loopLevel, 'exact', `${name}: must declare loopLevel: "exact"`)
    assert.equal(effect.includes, undefined, `${name}: runtime Effect instance must not carry package-only includes`)
    const glsl = fs.readFileSync(path.join(__dirname, `../effects/filter/${program}/glsl/${program}.glsl`), 'utf8')
    const wgsl = fs.readFileSync(path.join(__dirname, `../effects/filter/${program}/wgsl/${program}.wgsl`), 'utf8')
    assert.equal(hasFloatHash(glsl), false, `${name}: GLSL shader must use integer hashing`)
    assert.equal(hasFloatHash(wgsl), false, `${name}: WGSL shader must use integer hashing`)
    assert.equal(effect.capabilities, undefined, `${name}: must not declare CPU overlay capabilities`)
    assert.equal(effect.textures?.overlayTex, undefined, `${name}: must not allocate a CPU overlayTex`)
    assert.equal(effect._configAsyncInit, undefined, `${name}: must not configure asyncInit`)
    assert.equal(effect.asyncInit, Effect.prototype.asyncInit, `${name}: must not override asyncInit`)
    assert.equal(effect.passes.length, 1, `${name}: expected single GPU shader pass`)
    assert.equal(effect.passes[0].program, program, `${name}: unexpected shader program`)
    assert.deepEqual(effect.passes[0].inputs, { inputTex: 'inputTex' }, `${name}: pass must read only inputTex`)

    assert.deepEqual(Object.keys(effect.globals), Object.keys(globals), `${name}: parameter names must remain unchanged`)
    for (const [param, expected] of Object.entries(globals)) {
        const spec = effect.globals[param]
        assert.equal(spec.type, expected.type, `${name}.${param}: type`)
        assert.equal(spec.default, expected.default, `${name}.${param}: default`)
        assert.equal(spec.min, expected.min, `${name}.${param}: min`)
        assert.equal(spec.max, expected.max, `${name}.${param}: max`)
    }
    console.log(`  ✓ ${name} GPU shader contract passed`)
}

console.log('All tests passed for Fibers, Scratches, and StrayHair')
