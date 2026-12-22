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
    readCameraRenderer,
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

function withArrayProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Array.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Array.prototype[key]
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

test('w25-camera guards sparse arrays, non-string rule entries, non-JSON control values, and catalog fixture own props', () => {
    const validShaders = {
        main: {
            glsl: 'uniform mat4 viewMatrix; void main() {}',
            wgsl: 'fn main() { let m = viewMatrix; }',
        },
    }
    const validDef = {
        capabilities: [PROGRAM_CAMERA_CAPABILITY],
        globals: {
            rotation: { type: 'vec3', min: 0, max: 360, ui: { control: 'vector3' } },
            translation: { type: 'vec3', ui: { control: 'vector3' } },
            zoom: { type: 'float' },
            rotateX: { type: 'float' },
        },
    }

    withArrayProtoProps({ 0: 'rotateX', 1: 360 }, () => {
        const sparseLegacy = new Array(1)
        const sparseVec3 = new Array(1)
        const sparseFloats = new Array(1)
        const sparseInts = new Array(1)
        const sparseViewGlobals = new Array(1)
        const res = auditCameraRenderer('user/customCam', {
            definition: validDef,
            shaders: validShaders,
            spec: {
                forbiddenLegacy: sparseLegacy,
                requiredVec3: sparseVec3,
                requiredFloats: sparseFloats,
                requiredInts: sparseInts,
                requiredViewGlobals: sparseViewGlobals,
                rotationRange: null,
            },
        })
        assert.equal(res.ok, true, `unexpected sparse-rule failures: ${res.problems.join('; ')}`)
    })

    withArrayProtoProps({ 0: 0, 1: 360 }, () => {
        const sparseRange = new Array(2)
        const res = auditCameraRenderer('user/customCam', {
            definition: validDef,
            shaders: validShaders,
            spec: {
                forbiddenLegacy: [],
                requiredVec3: ['rotation'],
                requiredFloats: [],
                requiredInts: [],
                requiredViewGlobals: ['viewMatrix'],
                rotationRange: sparseRange,
            },
        })
        assert.equal(res.ok, false)
        assert.ok(res.problems.some((p) => p.includes('spec.rotationRange must be a [min, max] pair')))
    })

    withArrayProtoProps({ 0: PROGRAM_CAMERA_CAPABILITY }, () => {
        const res = auditCameraRenderer('user/customCam', {
            definition: {
                capabilities: new Array(1),
                globals: validDef.globals,
            },
            shaders: validShaders,
            spec: {
                forbiddenLegacy: [],
                requiredVec3: ['rotation'],
                requiredFloats: [],
                requiredInts: [],
                requiredViewGlobals: ['viewMatrix'],
                rotationRange: [0, 360],
            },
        })
        assert.equal(res.ok, false)
        assert.ok(res.problems.some((p) => p.includes('missing capability')))
    })

    const cyclicControl = {}
    cyclicControl.self = cyclicControl
    for (const badControl of [1n, Symbol('ctrl'), cyclicControl]) {
        const res = auditCameraRenderer('user/customCam', {
            definition: {
                capabilities: [PROGRAM_CAMERA_CAPABILITY],
                globals: {
                    rotation: {
                        type: 'vec3',
                        min: Symbol('min'),
                        max: Symbol('max'),
                        ui: { control: badControl },
                    },
                },
            },
            shaders: validShaders,
            spec: {
                forbiddenLegacy: [Symbol('badLegacy'), ''],
                requiredVec3: ['rotation', Symbol('badVec3'), 123],
                requiredFloats: [Symbol('badFloat')],
                requiredInts: [Symbol('badInt')],
                requiredViewGlobals: ['viewMatrix'],
                rotationRange: [0, 360],
            },
        })
        assert.equal(res.ok, false)
        assert.ok(res.problems.some((p) => p.includes('spec.forbiddenLegacy entries must be non-empty strings')))
        assert.ok(res.problems.some((p) => p.includes('spec.requiredVec3 entries must be non-empty strings')))
        assert.ok(res.problems.some((p) => p.includes('spec.requiredFloats entries must be non-empty strings')))
        assert.ok(res.problems.some((p) => p.includes('spec.requiredInts entries must be non-empty strings')))
        assert.ok(res.problems.some((p) => p.includes('must use ui.control "vector3"')))
        assert.ok(res.problems.some((p) => p.includes('rotation range must be [0, 360]')))
    }

    withArrayProtoProps({ 0: 'render/meshRender' }, () => {
        const sparseFailing = new Array(1)
        assert.throws(
            () => evaluateCameraFailures(sparseFailing, undefined, { expectedFailures: { camera: [] } }),
            TypeError,
        )

        const sparseExpected = new Array(1)
        const res = evaluateCameraFailures(
            ['render/meshRender'],
            undefined,
            { expectedFailures: { camera: sparseExpected } },
        )
        assert.equal(res.ok, false)
        assert.deepEqual(res.unexpected, ['render/meshRender'])
        assert.deepEqual(res.expected, [])
    })

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'w25-camera-catalog-own-'))
    try {
        const effectDir = path.join(tmpRoot, 'shaders/effects/render/renderLit3d')
        fs.mkdirSync(path.join(effectDir, 'glsl'), { recursive: true })
        fs.mkdirSync(path.join(effectDir, 'wgsl'), { recursive: true })
        fs.writeFileSync(path.join(effectDir, 'definition.json'), '{}\n')
        fs.writeFileSync(
            path.join(effectDir, 'glsl/renderLit3d.glsl'),
            'const float TAU = 6.2831853;\n// Prevent FMA contraction\n',
        )
        fs.writeFileSync(
            path.join(effectDir, 'wgsl/renderLit3d.wgsl'),
            'const TAU: f32 = 6.2831853;\n// Prevent FMA contraction\n',
        )

        withProtoProps(
            {
                globals: { leakedGlobal: { type: 'float' } },
                passes: { leakedPass: {} },
                textures: { leakedTex: {} },
                outputTex3d: 'leaked3d',
                outputGeo: 'leakedGeo',
                lightDirection: { leakedField: true },
            },
            () => {
                const { definition } = readCameraRenderer('render/renderLit3d', tmpRoot)
                assert.equal(definition.globals, undefined)
                const globals = { lightDirection: { default: [0.5, 0.5, 1] } }
                fs.writeFileSync(path.join(effectDir, 'definition.json'), JSON.stringify({ globals }))
                const { definition: current } = readCameraRenderer('render/renderLit3d', tmpRoot)
                assert.equal(Object.hasOwn(current.globals, 'leakedGlobal'), false)
                assert.equal(Object.hasOwn(current.globals.lightDirection, 'leakedField'), false)
                assert.deepEqual(current.globals.lightDirection.default, [0.5, 0.5, 1])
                assert.equal(current.passes, undefined)
                assert.equal(current.textures, undefined)
                assert.equal(current.outputTex3d, undefined)
                assert.equal(current.outputGeo, undefined)
            },
        )
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
})
