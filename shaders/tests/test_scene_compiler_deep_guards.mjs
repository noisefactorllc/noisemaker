import assert from 'node:assert/strict'
import test from 'node:test'

import { compileProgramCamera, compileProgramCameraCall, compileScene, compileScenes } from '../src/rendering/scene-compiler.js'

function makeSceneProgram(sceneAst, extra = {}) {
    return {
        plans: [{
            chain: [{
                op: '_scene.scene',
                args: { _ast: sceneAst },
            }],
        }],
        ...extra,
    }
}

test('scene-compiler reads camera projection/up/height/fov once without object-spread double-reads', () => {
    const counts = { projection: 0, up: 0, height: 0, fov: 0 }
    const kwargs = {}
    Object.defineProperty(kwargs, 'projection', {
        enumerable: true,
        configurable: true,
        get() {
            counts.projection += 1
            return { type: 'String', value: counts.projection <= 3 ? 'orthographic' : 'bogus' }
        },
    })
    Object.defineProperty(kwargs, 'up', {
        enumerable: true,
        configurable: true,
        get() {
            counts.up += 1
            return {
                type: 'ArrayLiteral',
                elements: [
                    { type: 'Number', value: 0 },
                    { type: 'Number', value: counts.up <= 3 ? 1 : NaN },
                    { type: 'Number', value: 0 },
                ],
            }
        },
    })
    Object.defineProperty(kwargs, 'height', {
        enumerable: true,
        configurable: true,
        get() {
            counts.height += 1
            return { type: 'Number', value: counts.height <= 3 ? 12 : -5 }
        },
    })
    Object.defineProperty(kwargs, 'fov', {
        enumerable: true,
        configurable: true,
        get() {
            counts.fov += 1
            return { type: 'Number', value: counts.fov <= 3 ? 50 : 999 }
        },
    })

    const ir = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{ type: 'Call', name: 'camera', args: [], kwargs }],
    }))
    assert.equal(ir.camera.projection, 'orthographic')
    assert.deepEqual(ir.camera.up, [0, 1, 0])
    assert.equal(ir.camera.height, 12)
    assert.equal(ir.camera.fov, 50)
    // 1: checkLiteralLimit, 2: collectDeclaredBinders, 3: compile pass.
    assert.deepEqual(counts, { projection: 3, up: 3, height: 3, fov: 3 })

    // compileProgramCamera also reads projection once (no pre-pass walks).
    let progProjReads = 0
    const camCall = {
        type: 'Call',
        name: 'camera',
        args: [],
        kwargs: {
            get projection() {
                progProjReads += 1
                return { type: 'String', value: progProjReads === 1 ? 'orthographic' : 'bogus' }
            },
            height: { type: 'Number', value: 8 },
        },
    }
    const progCam = compileProgramCamera(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [camCall],
    }))
    assert.equal(progCam.source, 'scene')
    assert.equal(progCam.fields.height, 8)
    assert.equal(progProjReads, 1)
})

test('scene-compiler vec2/vec3 calls survive Object.prototype.kwargs pollution', () => {
    Object.prototype.kwargs = { polluted: true }
    try {
        const cam = compileProgramCameraCall({
            type: 'Call',
            name: 'camera',
            args: [],
            kwargs: {
                pos: {
                    type: 'Call',
                    name: 'vec3',
                    args: [
                        { type: 'Number', value: 1 },
                        { type: 'Number', value: 2 },
                        { type: 'Number', value: 3 },
                    ],
                },
            },
        })
        assert.deepEqual(cam.fields.pos, [1, 2, 3])

        const ir = compileScene(makeSceneProgram({
            type: 'Call',
            name: 'scene',
            kwargs: {},
            args: [{
                type: 'Chain',
                chain: [
                    {
                        type: 'Call',
                        name: 'mesh',
                        args: [{ type: 'String', value: 'box' }],
                        kwargs: {
                            pos: {
                                type: 'Call',
                                name: 'vec3',
                                args: [
                                    { type: 'Number', value: 4 },
                                    { type: 'Number', value: 5 },
                                    { type: 'Number', value: 6 },
                                ],
                            },
                        },
                    },
                    {
                        type: 'Call',
                        name: 'material',
                        args: [{
                            type: 'Call',
                            name: 'surface',
                            args: [{ type: 'OutputRef', name: 'o0' }],
                            kwargs: {
                                uvScale: {
                                    type: 'Call',
                                    name: 'vec2',
                                    args: [
                                        { type: 'Number', value: 2 },
                                        { type: 'Number', value: 3 },
                                    ],
                                },
                            },
                        }],
                        kwargs: {},
                    },
                ],
            }],
        }))
        assert.deepEqual(ir.nodes[0].transform.position, [4, 5, 6])
        assert.deepEqual(ir.materials.mat_0.uvScale, [2, 3])
    } finally {
        delete Object.prototype.kwargs
    }
})

test('scene-compiler ignores Object.prototype pollution on Midi/Audio descriptors and reads each field once', () => {
    Object.prototype.zone = { type: 'Number', value: 0 }
    Object.prototype.nrpn = { type: 'Number', value: 1 }
    Object.prototype.channel = { type: 'Number', value: 99 }
    Object.prototype.cc = { type: 'Number', value: 99 }
    Object.prototype.band = { type: 'Number', value: 99 }
    try {
        let ccReads = 0
        let bandReads = 0
        const midiNode = {
            type: 'Midi',
            channel: { type: 'Number', value: 2 },
            get cc() {
                ccReads += 1
                return { type: 'Number', value: ccReads === 1 ? 7 : 999 }
            },
        }
        const audioNode = {
            type: 'Audio',
            get band() {
                bandReads += 1
                return { type: 'Number', value: bandReads === 1 ? 1 : 999 }
            },
        }
        const cam = compileProgramCameraCall({
            type: 'Call',
            name: 'camera',
            args: [],
            kwargs: {
                fov: midiNode,
                near: audioNode,
            },
        })
        assert.equal(cam.fields.fov.type, 'Midi')
        assert.equal(cam.fields.fov.channel, 2)
        assert.equal(cam.fields.fov.cc, 7)
        assert.equal(Object.hasOwn(cam.fields.fov, 'zone'), false)
        assert.equal(Object.hasOwn(cam.fields.fov, 'nrpn'), false)
        assert.equal(cam.fields.near.type, 'Audio')
        assert.equal(cam.fields.near.band, 1)
        assert.equal(Object.hasOwn(cam.fields.near, 'channel'), false)
        assert.equal(ccReads, 1)
        assert.equal(bandReads, 1)
    } finally {
        delete Object.prototype.zone
        delete Object.prototype.nrpn
        delete Object.prototype.channel
        delete Object.prototype.cc
        delete Object.prototype.band
    }
})

test('scene-compiler reads deform, ribbon, and scatter kwargs once during compile pass', () => {
    let strengthReads = 0
    const deformKwargs = {
        mode: { type: 'String', value: 'twist' },
        get strength() {
            strengthReads += 1
            return { type: 'Number', value: strengthReads <= 3 ? 0.5 : NaN }
        },
    }
    const irDeform = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{
            type: 'Chain',
            chain: [
                { type: 'Call', name: 'mesh', args: [{ type: 'String', value: 'box' }], kwargs: {} },
                { type: 'Call', name: 'deform', args: [], kwargs: deformKwargs },
            ],
        }],
    }))
    assert.equal(irDeform.nodes[0].deform.strength, 0.5)
    assert.equal(strengthReads, 3)

    let pointsReads = 0
    let widthReads = 0
    const ribbonKwargs = {
        get width() {
            widthReads += 1
            return { type: 'Number', value: widthReads <= 3 ? 0.25 : -1 }
        },
        get points() {
            pointsReads += 1
            return pointsReads <= 3
                ? {
                    type: 'ArrayLiteral',
                    elements: [
                        { type: 'ArrayLiteral', elements: [{ type: 'Number', value: 0 }, { type: 'Number', value: 0 }, { type: 'Number', value: 0 }] },
                        { type: 'ArrayLiteral', elements: [{ type: 'Number', value: 1 }, { type: 'Number', value: 0 }, { type: 'Number', value: 0 }] },
                    ],
                }
                : { type: 'Number', value: 0 }
        },
    }
    const irRibbon = compileScene(makeSceneProgram({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [{ type: 'Call', name: 'ribbon', args: [], kwargs: ribbonKwargs }],
    }))
    assert.equal(irRibbon.nodes[0].meshParams.width, 0.25)
    assert.equal(widthReads, 3)
    assert.equal(pointsReads, 3)
})

test('compileScene and compileScenes append diagnostics without invoking shadowed push or Array subclass setters', () => {
    const makeGiVolumeScene = () => ({
        type: 'Call',
        name: 'scene',
        kwargs: {},
        args: [
            { type: 'Call', name: 'gi', args: [], kwargs: { mode: { type: 'String', value: 'world' } } },
            { type: 'Call', name: 'volume', args: [{ type: 'VolRef', name: 'vol0' }], kwargs: {} },
        ],
    })

    const shadowed = []
    Object.defineProperty(shadowed, 'push', {
        value() { throw new Error('shadowed push') },
    })
    compileScene(makeSceneProgram(makeGiVolumeScene(), { diagnostics: shadowed }))
    assert.equal(shadowed.length, 1)
    assert.equal(shadowed[0].code, 'S018')

    class GuardedDiagnostics extends Array {}
    let setterCalled = false
    Object.defineProperty(GuardedDiagnostics.prototype, 0, {
        configurable: true,
        set() { setterCalled = true },
        get() { return undefined },
    })
    const subclassSink = new GuardedDiagnostics()
    compileScenes(makeSceneProgram(makeGiVolumeScene()), { diagnostics: subclassSink })
    assert.equal(setterCalled, false)
    assert.equal(subclassSink.length, 1)
    assert.equal(subclassSink[0].code, 'S018')
})

test('scene-compiler guards hostile Infinity/NaN Proxy array lengths without hanging', () => {
    for (const badLen of [NaN, -1, Infinity]) {
        const badProxy = new Proxy([], {
            get(target, prop, receiver) {
                if (prop === 'length') return badLen
                return Reflect.get(target, prop, receiver)
            },
        })
        const ir = compileScene(makeSceneProgram({
            type: 'Call',
            name: 'scene',
            kwargs: {},
            args: badProxy,
        }, { parts: badProxy }))
        assert.equal(ir.nodes.length, 0)
    }
})
