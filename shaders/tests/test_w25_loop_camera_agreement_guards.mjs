import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
    measureLoopMotion,
    measurePlaybackWrap,
    quantizedLoopRates,
    scanEffectLoopTerms,
    scanPlaybackTerms,
    scanShaderLoopTerms,
    validateTimeEvenReview,
} from '../../scripts/lib/w25-loop-check.mjs'
import {
    auditCameraCatalog,
    auditCameraRenderer,
    evaluateCameraFailures,
} from '../../scripts/lib/w25-camera.mjs'
import { agreementFingerprint } from '../../scripts/lib/agreement-source.mjs'

test('w25-loop-check rejects non-string sources, unsafe effectIds, non-function samplers, and array shaders', async () => {
    // Non-string shader sources must not crash on Symbol or coerce primitives/objects.
    assert.deepEqual(scanShaderLoopTerms(null), [])
    assert.deepEqual(scanShaderLoopTerms(undefined), [])
    assert.deepEqual(scanShaderLoopTerms(Symbol('glsl')), [])
    assert.deepEqual(scanShaderLoopTerms({ toString: () => 'float x = fbm(time);' }), [])

    assert.deepEqual(scanPlaybackTerms(null), [])
    assert.deepEqual(scanPlaybackTerms(undefined), [])
    assert.deepEqual(scanPlaybackTerms(Symbol('wgsl')), [])
    assert.deepEqual(scanPlaybackTerms({ toString: () => 'if (time == 0.0) {}' }), [])

    // scanEffectLoopTerms must reject invalid repoRoot and path-traversal effectIds.
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'w25-loop-guard-'))
    try {
        await fs.mkdir(path.join(tmpRoot, 'escape/glsl'), { recursive: true })
        await fs.writeFile(path.join(tmpRoot, 'escape/glsl/main.glsl'), 'float x = fbm(time);\n')

        assert.throws(() => scanEffectLoopTerms('', 'synth/noise'), TypeError)
        assert.throws(() => scanEffectLoopTerms(null, 'synth/noise'), TypeError)
        assert.throws(() => scanEffectLoopTerms(tmpRoot, '../../escape'), /Invalid effectId|escapes/)
        assert.throws(() => scanEffectLoopTerms(tmpRoot, '../escape'), /Invalid effectId|escapes/)
        assert.throws(() => scanEffectLoopTerms(tmpRoot, 'onlyone'), /Invalid effectId/)
        assert.throws(() => scanEffectLoopTerms(tmpRoot, null), /Invalid effectId/)
    } finally {
        await fs.rm(tmpRoot, { recursive: true, force: true })
    }

    // Array shaders must not be treated as a shader program map.
    assert.throws(
        () => validateTimeEvenReview('synth/test', { reviewer: 'rev', glsl: 'sin(time)', wgsl: 'sin(time)' }, [{ glsl: 'sin(time)', wgsl: 'sin(time)' }]),
        /missing or stale time-even glsl expression/,
    )
    assert.deepEqual(
        quantizedLoopRates([{ glsl: 'int(fract(time) * 4.0)' }]),
        [],
    )
    assert.deepEqual(
        quantizedLoopRates({ main: ['int(fract(time) * 4.0)'] }),
        [],
    )

    // Non-function samplers must fail fast with TypeError.
    const frame = { width: 1, height: 1, data: new Uint8Array([0, 0, 0, 255]) }
    await assert.rejects(() => measureLoopMotion(frame, null), TypeError)
    await assert.rejects(() => measureLoopMotion(frame, 'not-a-fn'), TypeError)
    await assert.rejects(() => measurePlaybackWrap(60, null), TypeError)
    await assert.rejects(() => measurePlaybackWrap(60, 123), TypeError)
})

test('w25-camera rejects array definitions, non-object specs, non-array rule lists, and string failingIds', () => {
    const arrayDef = auditCameraRenderer('render/meshRender', { definition: [], shaders: {} })
    assert.equal(arrayDef.ok, false)
    assert.match(arrayDef.problems[0], /missing definition/)

    // A non-object spec must never silently skip contract checks and pass.
    const stringSpec = auditCameraRenderer('render/meshRender', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {},
        },
        shaders: { main: { glsl: 'void main(){}', wgsl: 'fn main(){}' } },
        spec: 'invalid-spec',
    })
    assert.equal(stringSpec.ok, false)
    assert.match(stringSpec.problems[0], /invalid camera spec/)

    const arraySpec = auditCameraRenderer('render/meshRender', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {},
        },
        shaders: { main: { glsl: 'void main(){}', wgsl: 'fn main(){}' } },
        spec: [],
    })
    assert.equal(arraySpec.ok, false)
    assert.match(arraySpec.problems[0], /invalid camera spec/)

    // A string rule list (e.g., requiredVec3: 'rotation') must not iterate characters.
    const stringRule = auditCameraRenderer('render/custom', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {},
        },
        shaders: { main: { glsl: 'viewMatrix', wgsl: 'viewMatrix' } },
        spec: {
            requiredVec3: 'rotation',
            requiredViewGlobals: ['viewMatrix'],
        },
    })
    assert.equal(stringRule.ok, false)
    assert.ok(stringRule.problems.some(p => p.includes('spec.requiredVec3 must be an array')))
    assert.ok(!stringRule.problems.some(p => p.includes("missing vec3 parameter 'r'")))

    // Array shaders must not satisfy backend source checks.
    const arrayShaders = auditCameraRenderer('render/custom', {
        definition: {
            capabilities: [{ id: 'noisemaker/program-camera', version: 1 }],
            globals: {},
        },
        shaders: [{ glsl: 'viewMatrix', wgsl: 'viewMatrix' }],
        spec: { requiredViewGlobals: ['viewMatrix'] },
    })
    assert.equal(arrayShaders.ok, false)
    assert.ok(arrayShaders.problems.some(p => p.includes('missing GLSL shader sources')))
    assert.ok(arrayShaders.problems.some(p => p.includes('missing WGSL shader sources')))

    // evaluateCameraFailures must reject string failingIds instead of splitting into characters.
    const fakeWave = { expectedFailures: { camera: [] }, checks: { camera: {} } }
    assert.throws(() => evaluateCameraFailures('render/meshRender', undefined, fakeWave), TypeError)
    assert.throws(() => evaluateCameraFailures(42, undefined, fakeWave), TypeError)
    assert.throws(() => auditCameraCatalog(''), TypeError)
    assert.throws(() => auditCameraCatalog(null), TypeError)
})

test('agreementFingerprint rejects missing or non-string repository root paths', async () => {
    await assert.rejects(() => agreementFingerprint(undefined), TypeError)
    await assert.rejects(() => agreementFingerprint(null), TypeError)
    await assert.rejects(() => agreementFingerprint(''), TypeError)
    await assert.rejects(() => agreementFingerprint('   '), TypeError)
    await assert.rejects(() => agreementFingerprint(42), TypeError)
})
