/**
 * W26 Phase 1 signal and analytic math tests.
 *
 * Covers §3.4 fog distance metrics (`radial`, `plane`, `planeAbs`), off-axis
 * and synthetic negative forward projections, `linear`/`exp`/`exp2` blend
 * weights, linear-light mixing prior to tone mapping, and live descriptor
 * evaluation on `FogNode`.
 */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { SceneTree } from '../src/scene/tree.js'
import { sceneCameras, worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { SCENE_BINDING_RANGES, validateEvaluatedSceneBindings } from '../src/scene/binding-specs.js'
import { MidiState, AudioState } from '../src/runtime/external-input.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { MeshNode } from '../src/scene/mesh-node.js'
import { mat4, quat } from '../src/scene/linalg.js'
import {
    INSTANCE_FLOATS_PER_RECORD,
    planInstancedBatches
} from '../src/rendering/mesh-instancing.js'
import {
    FogNode,
    computeFogDistance,
    computeFogWeight,
    applyFogLinear
} from '../src/scene/fog.js'

registerOp('synth3d.noise3d', { name: 'noise3d', args: [] })
registerOp('synth.gradient', { name: 'gradient', args: [] })
registerStarterOps(['noise3d', 'synth3d.noise3d', 'gradient', 'synth.gradient'])

test('the composed group transforms points and inverse-transposes directions every frame', () => {
    const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(group(pos: [2, 3, 4], group(id: "rig", scale: [-2, 1, 1],
  camera(pos: [1, 0, 5], target: [1, 0, 0], up: [1, 1, 0]),
  light(type: "spot", pos: [1, 2, 3], dir: [1, -1, 0], intensity: 4)))).write(o0)`)))
    tree.updateWorldMatrices()
    const m = tree.cameraParent.getWorldMatrix()
    assert.deepEqual(worldPoint([], m, tree.camera.pos), [0, 3, 9])
    assert.deepEqual(worldPoint([], m, tree.camera.target), [0, 3, 4])
    const up = worldDirection([], m, tree.camera.up)
    approx(up[0], -1 / Math.sqrt(5))
    approx(up[1], 2 / Math.sqrt(5))
    const [light] = tree.lights
    assert.deepEqual(light.worldPosition, [0, 5, 7])
    approx(light.worldDirection[0], -1 / Math.sqrt(5))
    approx(light.worldDirection[1], -2 / Math.sqrt(5))
    assert.equal(light.intensity, 4)
    assert.deepEqual(light.position, [1, 2, 3])
    tree.camera.pos = [2, 0, 6]
    assert.deepEqual(worldPoint([], m, tree.camera.pos), [-2, 3, 10])
    tree.getById('rig').scale = [1, 2, 1]
    tree.updateWorldMatrices()
    assert.deepEqual(light.worldPosition, [3, 7, 7])
    tree.cameraParent.scale = [1, 0, 1]
    assert.throws(() => light.worldDirection, /singular/i)
})

function approx(actual, expected, eps = 1e-6, label = '') {
    assert.ok(
        Math.abs(actual - expected) <= eps,
        `${label}: expected ${expected} (±${eps}), got ${actual}`
    )
}

function tonemapPixel(linearRgb, exposure = 1) {
    return linearRgb.map(c => {
        const hdr = c * exposure
        const mapped = hdr / (hdr + 1)
        return Math.pow(mapped, 1 / 2.2)
    })
}

describe('W26 P1-4 fog() analytic distance, weight, and linear mix', () => {
    test('radial, plane, and planeAbs distance on on-axis, off-axis, and synthetic negative projections', () => {
        // On-axis sample 4 units in front of camera (viewPos.z = -4)
        approx(computeFogDistance([0, 0, -4], 'radial'), 4, 1e-6, 'on-axis radial')
        approx(computeFogDistance([0, 0, -4], 'plane'), 4, 1e-6, 'on-axis plane')
        approx(computeFogDistance([0, 0, -4], 'planeAbs'), 4, 1e-6, 'on-axis planeAbs')

        // Off-axis sample at (3, 0, -4): radial=5, plane=4, planeAbs=4
        approx(computeFogDistance([3, 0, -4], 'radial'), 5, 1e-6, 'off-axis radial')
        approx(computeFogDistance([3, 0, -4], 'plane'), 4, 1e-6, 'off-axis plane')
        approx(computeFogDistance([3, 0, -4], 'planeAbs'), 4, 1e-6, 'off-axis planeAbs')

        // Synthetic negative forward projection (viewPos.z = +4, behind camera plane)
        approx(computeFogDistance([3, 0, 4], 'radial'), 5, 1e-6, 'negative-proj radial')
        approx(computeFogDistance([3, 0, 4], 'plane'), 0, 1e-6, 'negative-proj plane clamped at 0')
        approx(computeFogDistance([3, 0, 4], 'planeAbs'), 4, 1e-6, 'negative-proj planeAbs')
    })

    test('linear, exp, and exp2 fog weights match §3.4 formulas and clamp cleanly', () => {
        // linear: clamp((d - near) / (far - near), 0, 1)
        approx(computeFogWeight(1, { mode: 'linear', near: 2, far: 10 }), 0, 1e-6, 'linear below near')
        approx(computeFogWeight(2, { mode: 'linear', near: 2, far: 10 }), 0, 1e-6, 'linear at near')
        approx(computeFogWeight(4, { mode: 'linear', near: 2, far: 10 }), 0.25, 1e-6, 'linear d=4')
        approx(computeFogWeight(6, { mode: 'linear', near: 2, far: 10 }), 0.5, 1e-6, 'linear d=6')
        approx(computeFogWeight(10, { mode: 'linear', near: 2, far: 10 }), 1, 1e-6, 'linear at far')
        approx(computeFogWeight(25, { mode: 'linear', near: 2, far: 10 }), 1, 1e-6, 'linear above far')
        approx(computeFogWeight(5, { mode: 'linear', near: 10, far: 10 }), 0, 1e-6, 'degenerate span')

        // exp: 1 - exp(-density * d)
        approx(computeFogWeight(0, { mode: 'exp', density: 0.2 }), 0, 1e-6, 'exp d=0')
        approx(computeFogWeight(4, { mode: 'exp', density: 0.2 }), 1 - Math.exp(-0.8), 1e-6, 'exp d=4')
        approx(computeFogWeight(8, { mode: 'exp', density: 0.2 }), 1 - Math.exp(-1.6), 1e-6, 'exp d=8')

        // exp2: 1 - exp(-(density * d)^2)
        approx(computeFogWeight(0, { mode: 'exp2', density: 0.18 }), 0, 1e-6, 'exp2 d=0')
        approx(computeFogWeight(4, { mode: 'exp2', density: 0.18 }), 1 - Math.exp(-Math.pow(0.18 * 4, 2)), 1e-6, 'exp2 d=4')
        approx(computeFogWeight(8, { mode: 'exp2', density: 0.18 }), 1 - Math.exp(-Math.pow(0.18 * 8, 2)), 1e-6, 'exp2 d=8')
    })

    test('fog mixes in linear light before tone mapping and gamma output', () => {
        const lit = [0.8, 0.2, 0.1]
        const fogColor = [0.2, 0.5, 0.9]
        const w = 0.5
        const mixedLinear = applyFogLinear(lit, fogColor, w)
        approx(mixedLinear[0], 0.5, 1e-6, 'linear R')
        approx(mixedLinear[1], 0.35, 1e-6, 'linear G')
        approx(mixedLinear[2], 0.5, 1e-6, 'linear B')

        const linearThenTonemap = tonemapPixel(mixedLinear, 1)
        const tonemapThenMix = tonemapPixel(lit, 1).map((c, i) => c * (1 - w) + tonemapPixel(fogColor, 1)[i] * w)
        assert.ok(
            Math.abs(linearThenTonemap[2] - tonemapThenMix[2]) > 0.02,
            'mixing in linear light before output transform differs measurably from post-tonemap mixing'
        )
    })

    test('FogNode bindings evaluate osc, midi, and audio descriptors consistently', () => {
        const dsl = `
search synth
scene(
  fog(
    mode: "exp",
    distance: "plane",
    color: [osc(type: oscKind.saw, min: 0, max: 1, speed: 1), midi(channel: 1, min: 0, max: 1), audio(band: audioBand.low, min: 0, max: 1)],
    density: osc(type: oscKind.saw, min: 0.01, max: 0.05, speed: 1)
  ),
  mesh("sphere")
).write(o0)
render(o0)
`
        const compiled = compile(dsl)
        assert.deepEqual(compiled.diagnostics, [])
        const tree = SceneTree.fromIR(compileScene(compiled))
        assert.ok(tree.fog instanceof FogNode)
        const bindings = collectBindings(tree)
        assert.equal(bindings.length, 4)

        const ext = {
            midi: { getChannelValue: () => 0.5, channels: new Map([[1, { value: 0.5, gate: 1 }]]) },
            audio: { bands: { low: 0.5 }, low: 0.5, getBand: () => 0.5 }
        }
        evaluateBindings(bindings, 0.5, ext)
        approx(tree.fog.color[0], 0.5, 1e-5, 'osc saw at t=0.5')
        approx(tree.fog.density, 0.3, 1e-5, 'osc density at t=0.5')
        assert.ok(Number.isFinite(tree.fog.color[1]), 'midi color[1] finite')
        assert.ok(Number.isFinite(tree.fog.color[2]), 'audio color[2] finite')
    })
})

function buildBoundScene(src) {
    const compiled = compile(src)
    assert.deepEqual(compiled.diagnostics, [], `expected clean compile, got ${JSON.stringify(compiled.diagnostics)}`)
    const ir = compileScene(compiled)
    const tree = SceneTree.fromIR(ir)
    const bindings = collectBindings(tree)
    return { compiled, ir, tree, bindings }
}

describe('scene.bindings2 scene binding expansion signal contract', () => {
    test('every scene.bindings2 bindable field maps normalized 0, 0.5, and 1 linearly onto its exact real-unit range', () => {
        const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
gradient().write(o1)
gradient().write(o2)
scene(
  ambient: osc(type: saw),
  exposure: osc(type: saw),
  reflections: osc(type: saw),
  ssao: osc(type: saw),
  ssaoRadius: osc(type: saw),
  background: [osc(type: saw), 0.1, 0.2],
  sky: [0.1, osc(type: saw), 0.3],
  ground: [0.1, 0.2, osc(type: saw)],
  environment(o2, intensity: osc(type: saw)),
  fog(mode: "exp", color: [osc(type: saw), 0.2, 0.4], density: osc(type: saw)),
  light(type: "directional", dir: [osc(type: saw), -1, 0], color: [osc(type: saw), 1, 1], intensity: osc(type: saw)),
  light(type: "point", pos: [osc(type: saw), 2, 0], color: [1, osc(type: saw), 1], falloff: 1),
  volume(vol0, id: "v0", threshold: osc(type: saw)),
  mesh("sphere", id: "m0")
    .material(solid(color: [osc(type: saw), 0.5, 0.5]).pbr(metallic: osc(type: saw), roughness: osc(type: saw)).emit(strength: osc(type: saw))),
  mesh("plane", id: "m1")
    .material(surface(o1, tint: [0.5, osc(type: saw), 0.5], uvScale: [osc(type: saw), 1], uvOffset: [osc(type: saw), 0]))
).write(o0)
render(o0)
`
        const { tree, bindings } = buildBoundScene(src)
        const vol = tree.getById('v0')
        const solidMat = tree.materials[tree.getById('m0').materialId]
        const surfMat = tree.materials[tree.getById('m1').materialId]

        const checkAt = (t, pct) => {
            evaluateBindings(bindings, t)
            const lerp = (r) => r.min + pct * (r.max - r.min)
            approx(tree.settings.ambient, lerp(SCENE_BINDING_RANGES.scene.ambient), 1e-6, `ambient@${t}`)
            approx(tree.settings.exposure, lerp(SCENE_BINDING_RANGES.scene.exposure), 1e-6, `exposure@${t}`)
            approx(tree.settings.reflections, lerp(SCENE_BINDING_RANGES.scene.reflections), 1e-6, `reflections@${t}`)
            approx(tree.settings.ssao, lerp(SCENE_BINDING_RANGES.scene.ssao), 1e-6, `ssao@${t}`)
            approx(tree.settings.ssaoRadius, lerp(SCENE_BINDING_RANGES.scene.ssaoRadius), 1e-6, `ssaoRadius@${t}`)
            approx(tree.settings.background[0], lerp(SCENE_BINDING_RANGES.scene.background), 1e-6, `background[0]@${t}`)
            approx(tree.settings.sky[1], lerp(SCENE_BINDING_RANGES.scene.sky), 1e-6, `sky[1]@${t}`)
            approx(tree.settings.ground[2], lerp(SCENE_BINDING_RANGES.scene.ground), 1e-6, `ground[2]@${t}`)
            approx(tree.environment.intensity, lerp(SCENE_BINDING_RANGES.environment.intensity), 1e-6, `environment.intensity@${t}`)
            approx(tree.fog.color[0], lerp(SCENE_BINDING_RANGES.fog.color), 1e-6, `fog.color[0]@${t}`)
            approx(tree.fog.density, lerp(SCENE_BINDING_RANGES.fog.density), 1e-6, `fog.density@${t}`)
            approx(tree.lights[0].direction[0], lerp(SCENE_BINDING_RANGES.light.dir), 1e-6, `light[0].dir[0]@${t}`)
            approx(tree.lights[0].color[0], lerp(SCENE_BINDING_RANGES.light.color), 1e-6, `light[0].color[0]@${t}`)
            approx(tree.lights[0].intensity, lerp(SCENE_BINDING_RANGES.light.intensity), 1e-6, `light[0].intensity@${t}`)
            approx(tree.lights[1].position[0], lerp(SCENE_BINDING_RANGES.light.pos), 1e-6, `light[1].pos[0]@${t}`)
            approx(tree.lights[1].color[1], lerp(SCENE_BINDING_RANGES.light.color), 1e-6, `light[1].color[1]@${t}`)
            approx(vol.threshold, lerp(SCENE_BINDING_RANGES.volume.threshold), 1e-6, `volume.threshold@${t}`)
            approx(solidMat.baseColor[0], lerp(SCENE_BINDING_RANGES.material.baseColor), 1e-6, `solid.color[0]@${t}`)
            approx(solidMat.pbr.metallic, lerp(SCENE_BINDING_RANGES.material.metallic), 1e-6, `pbr.metallic@${t}`)
            approx(solidMat.pbr.roughness, lerp(SCENE_BINDING_RANGES.material.roughness), 1e-6, `pbr.roughness@${t}`)
            approx(solidMat.emission, lerp(SCENE_BINDING_RANGES.material.emission), 1e-6, `emit.strength@${t}`)
            approx(surfMat.baseColor[1], lerp(SCENE_BINDING_RANGES.material.baseColor), 1e-6, `surface.tint[1]@${t}`)
            approx(surfMat.uvScale[0], lerp(SCENE_BINDING_RANGES.material.uvScale), 1e-6, `surface.uvScale[0]@${t}`)
            approx(surfMat.uvOffset[0], lerp(SCENE_BINDING_RANGES.material.uvOffset), 1e-6, `surface.uvOffset[0]@${t}`)
        }

        checkAt(0, 0)
        checkAt(0.5, 0.5)
        checkAt(0.999999, 0.999999)
    })

    test('osc, midi, and audio evaluate identically at equal normalized inputs and fall back to min offline', () => {
        const makeDsl = (expr) => `search synth, synth3d
noise3d().write3d(vol0, geo0)
gradient().write(o2)
scene(
  ambient: ${expr},
  exposure: ${expr},
  environment(o2, intensity: ${expr}),
  fog(mode: "exp", color: [${expr}, 0.2, 0.4], density: ${expr}),
  light(type: "point", pos: [${expr}, 2, 0], color: [${expr}, 1, 1], intensity: ${expr}),
  volume(vol0, id: "v0", threshold: ${expr}),
  mesh("sphere", id: "m0").material(solid(color: [${expr}, 0.5, 0.5]).emit(strength: ${expr}))
).write(o0)
render(o0)
`
        const oscRun = buildBoundScene(makeDsl('osc(type: saw, min: 0.2, max: 0.8)'))
        const midiRun = buildBoundScene(makeDsl('midi(channel: 1, mode: cc, cc: 7, min: 0.2, max: 0.8)'))
        const audioRun = buildBoundScene(makeDsl('audio(band: low, min: 0.2, max: 0.8)'))

        evaluateBindings(oscRun.bindings, 0, null)
        evaluateBindings(midiRun.bindings, 0, null)
        evaluateBindings(audioRun.bindings, 0, null)
        const snapshot = (t) => ({
            ambient: t.settings.ambient,
            exposure: t.settings.exposure,
            env: t.environment.intensity,
            fogR: t.fog.color[0],
            fogDensity: t.fog.density,
            posX: t.lights[0].position[0],
            colorR: t.lights[0].color[0],
            intensity: t.lights[0].intensity,
            threshold: t.getById('v0').threshold,
            solidR: t.materials[t.getById('m0').materialId].baseColor[0],
            emit: t.materials[t.getById('m0').materialId].emission
        })
        assert.deepEqual(snapshot(midiRun.tree), snapshot(oscRun.tree), 'offline midi fallback matches osc min')
        assert.deepEqual(snapshot(audioRun.tree), snapshot(oscRun.tree), 'offline audio fallback matches osc min')

        const norm = 64 / 127
        const midi = new MidiState()
        midi.getChannel(1).controlChange(7, 64)
        const audio = new AudioState()
        audio.low = norm
        evaluateBindings(oscRun.bindings, norm, null)
        evaluateBindings(midiRun.bindings, 0, { midi, audio: null })
        evaluateBindings(audioRun.bindings, 0, { midi: null, audio })

        const oscSnap = snapshot(oscRun.tree)
        const midiSnap = snapshot(midiRun.tree)
        const audioSnap = snapshot(audioRun.tree)
        for (const key of Object.keys(oscSnap)) {
            approx(midiSnap[key], oscSnap[key], 1e-6, `midi vs osc ${key}`)
            approx(audioSnap[key], oscSnap[key], 1e-6, `audio vs osc ${key}`)
        }
    })

    test('audio requirement discovery deduplicates a named channel across light, material, volume, fog, scene, and camera while preserving needsRaw', () => {
        const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
scene(
  ambient: audio(band: low, name: "Desk Mic", channel: 2),
  camera(fov: audio(band: mid, name: "Desk Mic", channel: 2)),
  fog(mode: "exp", density: audio(band: low, name: "Desk Mic", channel: 2)),
  light(type: "directional", dir: [0, -1, 0], color: [audio(band: high, name: "Desk Mic", channel: 2), 1, 1]),
  volume(vol0, threshold: audio(band: low, name: "Desk Mic", channel: 2)),
  mesh("box").material(solid(color: [1, 1, 1]).emit(strength: audio(band: raw, name: "Desk Mic", channel: 2)))
).write(o0)
render(o0)
`
        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const ir = compileScene(compiled)
        const tree = SceneTree.fromIR(ir)
        collectBindings(tree)

        const pipe = Object.create(Pipeline.prototype)
        pipe.graph = { passes: [], camera: null, sceneIR: ir }
        const reqs = pipe.getAudioInputRequirements()
        assert.equal(reqs.needsLegacy, false)
        assert.equal(reqs.selected.length, 1, 'repeated named channel must produce a single capture request')
        assert.deepEqual(reqs.selected[0], {
            id: null,
            name: 'Desk Mic',
            channel: 2,
            needsRaw: true
        })
    })

    test('invalid evaluated tuples (zero direction, crossed linear fog planes, singular parent, non-finite) throw deterministically with field and scope', () => {
        const zeroDir = buildBoundScene(`search synth
scene(
  light(type: "directional", dir: [osc(type: saw), osc(type: saw), osc(type: saw)]),
  mesh("box")
).write(o0)
render(o0)
`)
        assert.throws(
            () => evaluateBindings(zeroDir.bindings, 0.5),
            /light\[0\]\.dir.*zero-length/i,
            'midpoint zero direction must report light[0].dir'
        )

        const crossedFog = buildBoundScene(`search synth
scene(
  fog(mode: "linear", near: osc(type: saw, min: 0.002, max: 0.002), far: osc(type: saw, min: 0.001, max: 0.001)),
  mesh("box")
).write(o0)
render(o0)
`)
        assert.throws(
            () => evaluateBindings(crossedFog.bindings, 0),
            /fog\.far must be greater than fog\.near/i,
            'crossed linear fog planes must report fog.far / fog.near'
        )

        const singularParent = buildBoundScene(`search synth
scene(
  group(id: "rig-root", scale: [osc(type: saw), 1, 1],
    mesh("box")
  )
).write(o0)
render(o0)
`)
        assert.throws(
            () => evaluateBindings(singularParent.bindings, 0),
            /rig-root\.scale.*singular/i,
            'singular bound parent scale must report rig-root.scale'
        )
        assert.doesNotThrow(() => evaluateBindings(singularParent.bindings, 0.5))

        const badMat = { emission: Number.NaN }
        assert.throws(
            () => validateEvaluatedSceneBindings(null, [{ target: badMat, channel: 'emission', field: 'emit.strength', scope: 'mat_0' }]),
            /mat_0\.emit\.strength.*non-finite/i,
            'non-finite value must report scope and field'
        )
    })
})

describe('Scene instancing stateless determinism and template identity', () => {
    function makeInstanceTransform(position, rotation, scale) {
        const q = quat.fromEuler(quat.create(), rotation[0], rotation[1], rotation[2])
        return mat4.fromRotationTranslationScale(mat4.create(), q, position, scale)
    }

    function buildDeterministicInstances(count) {
        const out = []
        for (let i = 0; i < count; i++) {
            const t = count > 1 ? i / (count - 1) : 0
            const angle = (i * 37) % 360
            out.push({
                worldMatrix: makeInstanceTransform(
                    [(i % 8) - 3.5, Math.floor(i / 8) * 0.6, -0.25 * (i % 3)],
                    [angle * 0.25, angle, 0],
                    [0.6 + 0.3 * t, 0.8, 0.7 + 0.2 * ((i % 5) / 4)]
                ),
                baseColor: [0.2 + 0.7 * t, 0.35 + 0.4 * ((i % 4) / 3), 0.85 - 0.5 * t],
                metallic: 0.1 + 0.6 * t,
                roughness: 0.2 + 0.6 * (1 - t),
                emission: i % 4 === 0 ? 0.25 : 0,
                uvScale: [1 + (i % 3), 1],
                uvOffset: [0.1 * (i % 4), 0.05 * (i % 2)],
                scalars: [i, t, count, 1],
                indexPath: [i]
            })
        }
        return out
    }

    test('stateless instance stream evaluation is bit-identical and invariant to appended siblings', () => {
        const handle = { meshId: 'scene_mesh_0', texWidth: 6, texHeight: 6, vertexCount: 36 }
        const material = {
            baseColor: [1, 1, 1],
            uvScale: [1, 1],
            uvOffset: [0, 0],
            metallic: 0,
            roughness: 0.5,
            emission: 0,
            albedoSurface: null
        }
        const node = new MeshNode({ id: 'signal_instances', meshType: 'box' })

        const streamA = buildDeterministicInstances(12)
        const streamB = buildDeterministicInstances(12)
        const planA = planInstancedBatches([{ node, handle, material, instances: streamA }])
        const planB = planInstancedBatches([{ node, handle, material, instances: streamB }])

        assert.equal(planA.totalInstances, 12)
        assert.deepEqual(Array.from(planA.packedData), Array.from(planB.packedData))

        const siblingHandle = { meshId: 'scene_mesh_1', texWidth: 8, texHeight: 8, vertexCount: 64 }
        const siblingNode = new MeshNode({ id: 'sibling_mesh', meshType: 'sphere' })
        const planWithSibling = planInstancedBatches([
            { node, handle, material, instances: streamA },
            { node: siblingNode, handle: siblingHandle, material, instances: buildDeterministicInstances(2) }
        ])

        const sliceLen = 12 * INSTANCE_FLOATS_PER_RECORD
        assert.deepEqual(
            Array.from(planWithSibling.packedData.subarray(0, sliceLen)),
            Array.from(planA.packedData.subarray(0, sliceLen))
        )
    })

    test('template node lookup preserves zero and false ids alongside instanced streams', () => {
        const tree = SceneTree.fromIR({
            camera: { fov: 60, near: 0.1, far: 100, position: [0, 0, 5], target: [0, 0, 0] },
            lights: [{ type: 'directional', direction: [0, -1, 0], color: [1, 1, 1], intensity: 1 }],
            settings: { ambient: 0.2 },
            materials: { mat_0: { baseColor: [0.8, 0.5, 0.3], pbr: { metallic: 0.1, roughness: 0.5 } } },
            nodes: [
                { id: 0, type: 'mesh', meshType: 'box', material: 'mat_0' },
                { id: false, type: 'mesh', meshType: 'sphere', material: 'mat_0' }
            ]
        })

        const zeroNode = tree.getById(0)
        const falseNode = tree.getById(false)
        assert.ok(zeroNode, 'numeric zero id must resolve')
        assert.ok(falseNode, 'boolean false id must resolve')

        zeroNode.instances = buildDeterministicInstances(3)
        falseNode.instances = buildDeterministicInstances(2)
        assert.equal(tree.getById(0).instances.length, 3)
        assert.equal(tree.getById(false).instances.length, 2)
    })
})

test('GAP-632: fog helpers handle null params, Symbol/null-prototype coords, and null/short RGB colors', () => {
    approx(computeFogWeight(10, null), 0.1, 1e-6, 'null params falls back to default linear near=0 far=100')
    assert.equal(computeFogDistance([Symbol('x'), 0, 0]), 0)
    assert.equal(computeFogDistance([Object.create(null), 0, 0]), 0)
    assert.equal(computeFogDistance('123'), 0)

    assert.deepEqual(applyFogLinear(null, [0.4, 0.6, 0.8], 0.5), [0.2, 0.3, 0.4])
    assert.deepEqual(applyFogLinear([0.8, 0.4, 0.2], null, 0.5), [0.4, 0.2, 0.1])
    assert.deepEqual(applyFogLinear([0.6], [0.2, NaN, 1], 0.5), [0.4, 0, 0.5])
})

test('GAP-632: sceneCameras guards non-array args and cyclic groups, and worldPoint/worldDirection validate inputs atomically', () => {
    assert.deepEqual([...sceneCameras(null)], [])
    assert.deepEqual([...sceneCameras({ args: 123 })], [])
    const cyclicGroup = { type: 'Call', name: 'group', args: [] }
    const camCall = { type: 'Call', name: 'camera', args: [] }
    cyclicGroup.args.push(camCall, cyclicGroup)
    assert.deepEqual([...sceneCameras({ args: [cyclicGroup] })], [camCall])

    const identity = mat4.create()
    assert.throws(() => worldPoint(null, identity, [1, 2, 3]), TypeError)
    assert.throws(() => worldPoint([], [1, 2], [1, 2, 3]), TypeError)
    assert.throws(() => worldPoint([], identity, [1, 2]), TypeError)
    assert.throws(() => worldDirection(null, identity, [0, 1, 0]), TypeError)
    assert.throws(() => worldDirection([], [1, 2], [0, 1, 0]), TypeError)
    assert.throws(() => worldDirection([], identity, [0, 1]), TypeError)

    const out = [9, 8, 7]
    assert.throws(() => worldDirection(out, identity, [0, 0, 0]), RangeError)
    assert.deepEqual(out, [9, 8, 7], 'failed worldDirection must leave out untouched')
})

test('GAP-632: validateEvaluatedSceneBindings formats null-prototype/Symbol values and rejects malformed parent matrices with RangeError', () => {
    assert.throws(
        () => validateEvaluatedSceneBindings(null, [{
            target: { x: Object.create(null) },
            channel: 'x',
            scope: Object.create(null),
            field: Symbol('f')
        }]),
        (err) => err instanceof RangeError && /non-finite value/.test(err.message)
    )
    assert.throws(
        () => validateEvaluatedSceneBindings(null, [{
            target: { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => null },
            channel: 'scale',
            index: 0,
            kind: 'transform',
            scope: 'rig'
        }]),
        (err) => err instanceof RangeError && /non-finite parent transform/.test(err.message)
    )
    assert.throws(
        () => validateEvaluatedSceneBindings(null, [{
            target: { _scale: [1, 1, 1], children: [{}], getWorldMatrix: () => [1, 0, 0] },
            channel: 'scale',
            index: 0,
            kind: 'transform',
            scope: 'rig'
        }]),
        (err) => err instanceof RangeError && /non-finite parent transform/.test(err.message)
    )
})
