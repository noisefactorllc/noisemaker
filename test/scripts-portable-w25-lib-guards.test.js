import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    checkDownstreamParticleStateSize,
    checkPointsEmitDefinition,
} from '../scripts/check-w25-particles.mjs'
import { DEFAULT_PACKAGE, validatePortable } from '../scripts/validate-portable.mjs'
import { collectionPackage, packageEntries } from '../scripts/package-portable.mjs'
import {
    collectRequiredCatalogEffects,
    computeReferenceTolerance,
    evaluateNoiseRangeGrid,
    measureChannelPercentiles,
    renderNoiseCaseDsl,
    resolveActiveTolerances,
} from '../scripts/lib/w25-noise-range.mjs'
import {
    PROGRAM_CAMERA_CAPABILITY,
    auditCameraRenderer,
    evaluateCameraFailures,
} from '../scripts/lib/w25-camera.mjs'

function withProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

async function withProtoPropsAsync(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return await fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

test('check-w25-particles ignores inherited Object.prototype properties on definitions and specs', () => {
    withProtoProps(
        {
            globals: {
                heightTex: {
                    type: 'surface',
                    unset: 'chain',
                    colorModeUniform: 'fieldActive',
                    ui: { category: 'input', control: 'surface' },
                },
                diffuseTex: {
                    type: 'surface',
                    unset: 'chain',
                    colorModeUniform: 'diffuseActive',
                    ui: { category: 'input', control: 'surface' },
                },
                stateSize: {
                    type: 'int',
                    default: 256,
                    uniform: 'stateSize',
                    ui: { control: false },
                },
            },
            passes: [{ program: 'init', inputs: { diffuseTex: 'diffuseTex' } }],
            type: 'surface',
            unset: 'chain',
            colorModeUniform: 'fieldActive',
            ui: { category: 'input', control: 'surface' },
            program: 'init',
            inputs: { diffuseTex: 'diffuseTex' },
            default: 256,
            uniform: 'stateSize',
            textures: {
                state: { width: { param: 'stateSize', default: 128, inherit: true } },
            },
        },
        () => {
            const emitProblems = checkPointsEmitDefinition({})
            assert.ok(
                emitProblems.some((p) => p.includes("missing surface global 'heightTex'")),
                `expected missing heightTex problem, got: ${JSON.stringify(emitProblems)}`,
            )
            assert.ok(
                emitProblems.some((p) => p.includes('missing init pass')),
                `expected missing init pass problem, got: ${JSON.stringify(emitProblems)}`,
            )

            const partialEmitProblems = checkPointsEmitDefinition({
                globals: { heightTex: {}, diffuseTex: {} },
                passes: [{}],
            })
            assert.ok(
                partialEmitProblems.some((p) => p.includes("missing surface global 'heightTex'")),
                `expected inherited spec.type to be ignored, got: ${JSON.stringify(partialEmitProblems)}`,
            )
            assert.ok(
                partialEmitProblems.some((p) => p.includes('missing init pass')),
                `expected inherited pass.program to be ignored, got: ${JSON.stringify(partialEmitProblems)}`,
            )

            const dsProblems = checkDownstreamParticleStateSize('points/flow', {})
            assert.ok(
                dsProblems.some((p) => p.includes("missing hidden global 'stateSize'")),
                `expected missing stateSize problem, got: ${JSON.stringify(dsProblems)}`,
            )
            assert.ok(
                !dsProblems.some((p) => p.includes('textures.state')),
                `expected inherited textures to be ignored, got: ${JSON.stringify(dsProblems)}`,
            )

            const partialDsProblems = checkDownstreamParticleStateSize('points/flow', {
                globals: { stateSize: {} },
            })
            assert.ok(
                partialDsProblems.some((p) => p.includes('default must be 256')),
                `expected inherited spec.default to be ignored, got: ${JSON.stringify(partialDsProblems)}`,
            )
        },
    )
})

test('validatePortable ignores inherited Object.prototype.backend option', async () => {
    await withProtoPropsAsync({ backend: 'bogus-inherited-backend' }, async () => {
        const problems = await validatePortable(DEFAULT_PACKAGE, {})
        assert.deepEqual(problems, [])
    })
})

test('package-portable ignores inherited Object.prototype fields in collectionPackage and packageEntries', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'noisemaker-unitf-pkg-'))
    try {
        const fakeEffectDir = path.join(tmp, 'effect')
        fs.mkdirSync(fakeEffectDir, { recursive: true })
        fs.writeFileSync(path.join(fakeEffectDir, 'definition.json'), JSON.stringify({}))

        withProtoProps(
            {
                namespace: 'abstract',
                func: 'demoFunc',
                passes: { scene: { program: 'synthDemoFunc' } },
                defaultProgram: 'search abstract\ndemoFunc().write(o0)\nrender(o0)',
                includes: ['shared/does-not-exist-polluted.glsl'],
            },
            () => {
                assert.throws(
                    () => collectionPackage(fakeEffectDir, path.join(tmp, 'out')),
                    /Expected a collection catalog definition/,
                )
                const entries = packageEntries(
                    path.resolve('shaders/effects/synth/noise'),
                )
                assert.ok(Array.isArray(entries) && entries.length > 0)
            },
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('w25-noise-range ignores inherited Object.prototype properties on options and records', () => {
    const rgba = new Float32Array([0.1, 0.2, 0.3, 1.0, 0.9, 0.8, 0.7, 1.0])

    withProtoProps(
        {
            channels: ['invalid'],
            low: 2,
            high: -1,
            p005: 0.25,
            p995: 0.75,
            p005Spread: 99,
            p995Spread: 99,
            percentiles: { r: { p005: 0.25, p995: 0.75 } },
            setting: { ridges: true, octaves: 9 },
            reference: { r: { p005: 0.25, p995: 0.75 } },
            tolerances: { r: { p005Spread: 1, p995Spread: 1 } },
            gridMeasurements: [],
            dslTemplate: 'search synth\nnoise(seed: {seed}).write(o0)',
            seed: 42,
            octaves: 3,
            ridges: true,
            recordedTolerances: { webgl2: { r: { p005Spread: 0, p995Spread: 0 } } },
            measuredTolerances: { r: { p005Spread: 1, p995Spread: 1 } },
            requireRecordedTolerance: true,
            cases: {
                'synth/fake': {
                    dslTemplate: 'search synth\nfake().write(o0)',
                },
            },
        },
        () => {
            const pct = measureChannelPercentiles(rgba, {})
            assert.deepEqual(Object.keys(pct), ['r', 'g', 'b'])

            assert.throws(
                () => computeReferenceTolerance([{ r: {} }], ['r']),
                /Missing or non-finite channel r/,
            )

            assert.throws(
                () => evaluateNoiseRangeGrid({}),
                /reference measurements are required/,
            )

            assert.throws(
                () => evaluateNoiseRangeGrid({
                    reference: { r: { p005: 0.1, p995: 0.9 } },
                    tolerances: { r: {} },
                    gridMeasurements: [{ setting: { ridges: false, octaves: 1 }, percentiles: { r: { p005: 0.1, p995: 0.9 } } }],
                    channels: ['r'],
                }),
                /tolerances for channel r/,
            )

            assert.throws(
                () => renderNoiseCaseDsl({}, { seed: 1, octaves: 1, ridges: false }),
                /dslTemplate/,
            )

            const rendered = renderNoiseCaseDsl(
                { dslTemplate: '{seed}:{octaves}:{ridges}' },
                {},
            )
            assert.equal(rendered, 'undefined:undefined:undefined')

            const resolved = resolveActiveTolerances('synth/noise', 'webgl2', {})
            assert.equal(resolved.ok, true)
            assert.equal(resolved.tolerances, null)

            const needed = collectRequiredCatalogEffects(['synth/fake'], {})
            assert.deepEqual(needed, ['synth/fake'])
        },
    )
})

test('w25-camera ignores inherited Object.prototype properties in auditCameraRenderer and evaluateCameraFailures', () => {
    const validShaders = {
        main: {
            glsl: 'uniform mat4 viewMatrix; void main() {}',
            wgsl: 'fn main() { let m = viewMatrix; }',
        },
    }

    withProtoProps(
        {
            definition: {
                capabilities: [PROGRAM_CAMERA_CAPABILITY],
                globals: {
                    rotation: { type: 'vec3', min: 0, max: 360, ui: { control: 'vector3' } },
                    translation: { type: 'vec3', ui: { control: 'vector3' } },
                    zoom: { type: 'float' },
                },
            },
            shaders: validShaders,
            spec: {
                requiredVec3: [],
                requiredFloats: [],
                forbiddenLegacy: [],
                rotationRange: null,
                requiredViewGlobals: [],
            },
            capabilities: [PROGRAM_CAMERA_CAPABILITY],
            id: PROGRAM_CAMERA_CAPABILITY.id,
            version: PROGRAM_CAMERA_CAPABILITY.version,
            globals: {
                rotation: { type: 'vec3', min: 0, max: 360, ui: { control: 'vector3' } },
                translation: { type: 'vec3', ui: { control: 'vector3' } },
                zoom: { type: 'float' },
            },
            type: 'vec3',
            ui: { control: 'vector3' },
            min: 0,
            max: 360,
            requiredInts: ['bogusInt'],
            rotationRange: [0, 1],
            expectedFailures: { camera: ['render/meshRender'] },
            camera: ['render/meshRender'],
        },
        () => {
            const missingDef = auditCameraRenderer('user/customCam', {})
            assert.equal(missingDef.ok, false)
            assert.ok(missingDef.problems.some((p) => p.includes('missing definition')))

            const emptyDef = auditCameraRenderer('user/customCam', {
                definition: { capabilities: [{}], globals: { rotation: {} } },
                shaders: validShaders,
                spec: {
                    requiredVec3: ['rotation'],
                    requiredFloats: [],
                    forbiddenLegacy: [],
                    requiredViewGlobals: ['viewMatrix'],
                },
            })
            assert.equal(emptyDef.ok, false)
            assert.ok(emptyDef.problems.some((p) => p.includes('missing capability')))
            assert.ok(emptyDef.problems.some((p) => p.includes("missing vec3 parameter 'rotation'")))
            assert.ok(!emptyDef.problems.some((p) => p.includes('bogusInt')))

            const evalRes = evaluateCameraFailures(
                ['render/meshRender'],
                undefined,
                {},
            )
            assert.equal(evalRes.ok, false)
            assert.deepEqual(evalRes.unexpected, ['render/meshRender'])
            assert.deepEqual(evalRes.expected, [])

            const evalResNested = evaluateCameraFailures(
                ['render/meshRender'],
                undefined,
                { expectedFailures: {} },
            )
            assert.equal(evalResNested.ok, false)
            assert.deepEqual(evalResNested.unexpected, ['render/meshRender'])
            assert.deepEqual(evalResNested.expected, [])
        },
    )
})
