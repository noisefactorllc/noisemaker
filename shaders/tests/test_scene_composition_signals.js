/**
 * W26 Phase 1 signal and analytic math tests.
 *
 * Covers §3.4 fog distance metrics (`radial`, `plane`, `planeAbs`), off-axis
 * and synthetic negative forward projections, `linear`/`exp`/`exp2` blend
 * weights, linear-light mixing prior to tone mapping, and live descriptor
 * evaluation on `FogNode`.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { describe, test } from 'node:test'
import { cornerHash, latticeOffset, snoise } from '../src/scene/signal-noise.js'
import { colorMix, hsl } from '../src/scene/colors.js'
import { referenceNoise, SIGNAL_GOLDENS } from './helpers/scene-signal-reference.mjs'
import { waveViews } from './helpers/scene-studies.mjs'
import { seamFrameTime } from '../../scripts/lib/loop-seam.mjs'
import { SimulationClock } from '../src/runtime/simulation-clock.js'

import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compileProgramCamera, compileScene, isAnimationDescriptor } from '../src/rendering/scene-compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { SceneTree } from '../src/scene/tree.js'
import { sceneCameras, worldDirection, worldPoint } from '../src/scene/hierarchy.js'
import { collectBindings, evaluateBindings, keepBindingValues } from '../src/scene/bindings.js'
import { evaluateSignal, isSceneSignal } from '../src/scene/signals.js'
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

describe('Stateful scene expressions', () => {
    const source = fs.readFileSync(new URL('./fixtures/scene-composition/signals-stateful.dsl', import.meta.url), 'utf8')
    const make = () => {
        const result = compile(source)
        assert.deepEqual(result.diagnostics, [])
        const tree = SceneTree.fromIR(compileScene(result))
        const bindings = collectBindings(tree, 1)
        const box = tree.getById('movement')
        const draw = phase => {
            evaluateBindings(bindings, phase)
            return [...box.position, ...box.rotation]
        }
        return { bindings, draw }
    }

    test('all eight operators share fixed ticks at 24, 30 and 60 fps', () => {
        const replay = fps => {
            const { draw } = make()
            const trace = []
            for (let i = 0; i <= fps; i++) {
                const phase = (i % fps) / fps
                const values = draw(phase)
                assert.deepEqual(draw(phase), values, 'redraw advanced the simulation')
                if (i % (fps / 6) === 0) trace.push(...values)
            }
            return new Float64Array(trace)
        }
        const trace = replay(60)
        assert.deepEqual(replay(24), trace)
        assert.deepEqual(replay(30), trace)
        const { draw } = make()
        const first = draw(0)
        const next = draw(1 / 60)
        approx(first[0], Math.expm1(-1 / 6))
        assert.ok(next[1] > first[1])
        approx(next[2], 0.5 / 60)
        assert.equal(next[3], 45, 'select reads counter and pulse on this step')
        assert.equal(next[4], 3)
    })

    test('an offline jump re-anchors at the requested step without stale history', () => {
        const tree = SceneTree.fromIR(compileScene(compile(source)))
        const bindings = collectBindings(tree)
        const draw = phase => {
            evaluateBindings(bindings, phase)
            return [...tree.getById('movement').position, ...tree.getById('movement').rotation]
        }
        const original = draw(0.25)
        assert.notDeepEqual(draw(0.75), original)
        assert.deepEqual(draw(0.25), original)
    })

    test('a staged camera previews its own history and a refusal rolls the clock back', () => {
        const program = compile('search synth\nscene(camera(fov: smooth(51, tau: 0, _id: "zoom") + 180 * time), mesh("box")).write(o0)')
        const camera = compileProgramCamera(program)
        const bindings = collectBindings(SceneTree.fromIR(compileScene(program)), 10, camera)
        const renderer = new CanvasRenderer()
        renderer._pipeline = Object.create(Pipeline.prototype)
        renderer._commitProgramCamera(camera, bindings)
        assert.equal(renderer.camera.fov, 51)
        assert.equal(bindings.signalClock.get('zoom'), undefined)
        renderer._sceneBindings = bindings
        assert.equal(renderer._preflightCamera(0.9).code, 'ERR_CAMERA_REFUSED')
        assert.equal(bindings.signalClock.get('zoom'), undefined)
        assert.equal(renderer.camera.fov, 51)
        assert.equal(renderer._preflightCamera(0), null)
        assert.equal(bindings.signalClock.get('zoom'), 51)
    })

    test('reset, seek and restored captures keep independent histories', () => {
        const { bindings, draw } = make()
        const control = make()
        const first = draw(0)
        control.draw(0)
        const restore = keepBindingValues(bindings)
        draw(0.25)
        restore()
        const next = control.draw(1 / 60)
        assert.deepEqual(draw(1 / 60), next)
        bindings.signalClock.seek(0.5)
        assert.deepEqual(draw(0.5), next)
        bindings.signalClock.reset()
        assert.deepEqual(draw(0), first)
        assert.deepEqual(control.draw(1 / 60), next)
    })

    test('history is forbidden inside echo and new spellings remain legal binders', () => {
        const bad = fs.readFileSync(new URL('./fixtures/scene-composition/signals-stateful-errors.dsl', import.meta.url), 'utf8')
        assert.throws(() => compileScene(compile(bad)), /echo\(\).*stateful.*line 5 col [1-9]/)
        for (const name of ['smooth', 'interp', 'inertia', 'pulse', 'hold', 'counter', 'integrate', 'select']) {
            const ir = compileScene(compile(`search synth\nscene(iterate(${name}: 2, mesh("box", pos: [${name}.index, 0, 0]))).write(o0)`))
            const tree = SceneTree.fromIR(ir)
            tree.expandReplicatedInstances()
            assert.deepEqual(tree.getMeshNodes()[0].instances.map(i => i.worldMatrix[12]), [0, 1])
        }
    })

    test('invalid scalar, trigger and array arguments identify the source', () => {
        for (const expr of ['smooth(time, _id: "s")', 'counter(1, wrap: 4, _id: "c")',
            'select(0, [], _id: "i")', 'hold("wrong", 0, _id: "h")']) {
            const dsl = `search synth\nscene(mesh("box", pos: [${expr}, 0, 0])).write(o0)`
            assert.throws(() => compileScene(compile(dsl)), /line 2 col [1-9]/, expr)
        }
    })
})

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
        assert.equal(computeFogWeight(2 ** -60, { mode: 'exp', density: 1 }), 2 ** -60)
        assert.equal(computeFogWeight(2 ** -30, { mode: 'exp2', density: 1 }), 2 ** -60)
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

for (const [operation, folded, live, midpoint, quarter] of [
    ['map', 'map(0.5, from: [0, 1], to: [0, 2])', 'map(time, from: [0, 1], to: [0, 2])', 1, 0.5],
    ['remainder', '-5 % 3', '(-6 + time * 2) % 3', -2, -2.5]
]) {
    for (const [mode, expression] of [['folded', folded], ['live', live]]) {
        test(`scene signal Check 1: ${mode} ${operation} evaluates in real units`, () => {
            const { tree, bindings } = buildBoundScene(`search synth
migration 10
scene(light(type: "point", pos: [${expression}, 2, 3]), mesh("sphere")).write(o0)
render(o0)`)
            assert.equal(bindings.length, mode === 'live' ? 1 : 0)
            evaluateBindings(bindings, 0.5)
            assert.equal(tree.lights[0].position[0], midpoint)
            evaluateBindings(bindings, 0.25)
            assert.equal(tree.lights[0].position[0], mode === 'live' ? quarter : midpoint)
        })
    }
}

describe('native signals in scene fields', () => {
    const scene = fields => buildBoundScene(`search synth\nscene(${fields}, mesh("sphere")).write(o0)`)
    const scalar = (expr, t) => {
        const { tree, bindings } = scene(`light(type: "point", pos: [${expr}, 1, 2])`)
        evaluateBindings(bindings, t)
        return tree.lights[0].position[0]
    }
    test('closed and live arithmetic use real division and truncating remainder', () => {
        for (const [expr, value] of [
            ['1 / 4', 0.25], ['1 + 5 % 3 * 2', 5], ['-5 % -3', -2],
            ['map(2)', 1], ['map(2, from: [2, 0], to: [4, -1])', 4],
            ['map(-1, to: [1, 3], clamp: false)', -1],
            ['sin(Math.PI / 2) - cos(0) + tan(0)', 0], ['abs(-1.5)', 1.5],
            ['min(3, max(1, 2))', 2], ['pow(2, 3) + sqrt(4)', 10],
            ['floor(0.9) + ceil(0.1) + round(0.5) + fract(-1.25)', 2.75]
        ]) {
            approx(scalar(expr, 0), value)
            approx(scalar(`time + (${expr})`, 0.25), value + 0.25)
        }
        approx(scalar('time / 4', 1), 0.25)
        approx(scalar('map(time, from: [1, 0], to: [-1, 1])', 0.25), 0.5)
        approx(scalar('sin(time) + pow(time, 2) + sqrt(time)', 0.25), Math.sin(0.25) + 0.5625)
    })

    test('unclamped map extrapolates small output spans without cancelling their offset', () => {
        const near = '[1, 1 + pow(2, -52)]'
        assert.equal(scalar('map(pow(2, 54), to: [1, 1], clamp: false)', 0), 1)
        assert.equal(scalar(`map(pow(2, 54), to: ${near}, clamp: false)`, 0), 5)
        assert.equal(scalar(`map(time * pow(2, 55), to: ${near}, clamp: false)`, 0.5), 5)
        assert.equal(scalar(`map(-time * pow(2, 55), to: ${near}, clamp: false)`, 0.5), -3)
    })

    test('unclamped map keeps finite results when only the interpolation fraction overflows', () => {
        const from = '[0, pow(2, -1022)]'
        const to = '[0, pow(2, -1021)]'
        assert.equal(scalar(`map(4, from: ${from}, to: ${to}, clamp: false)`, 0), 8)
        assert.equal(scalar(`map(time * -8, from: ${from}, to: ${to}, clamp: false)`, 0.5), -8)
        assert.equal(scalar(`map(4, from: ${from}, to: [1, 1], clamp: false)`, 0), 1)
    })

    test('map() handles extreme finite input spans without returning 0 or throwing (GAP-744)', () => {
        const evalMap = (a, from, to = [0, 1], clamp = true) => evaluateSignal({
            type: 'SceneSignal',
            op: 'map',
            args: [{ type: 'SceneSignal', op: 'time', args: [] }, from, to, clamp],
        }, a)
        assert.equal(evalMap(0, [-1e308, 1e308]), 0.5)
        assert.equal(evalMap(1e308, [-1e308, 1e308]), 1)
        assert.equal(evalMap(-1e308, [-1e308, 1e308]), 0)
        assert.equal(evalMap(1e308, [1e308, -1e308]), 0)
        assert.equal(evalMap(-1e308, [1e308, -1e308]), 1)
        assert.equal(evalMap(-1e308, [0, 1e308]), 0)
        assert.equal(evalMap(-1e308, [0, 1e308], [0, 1], false), -1)
        assert.equal(evalMap(2 ** -50, [0, Number.MIN_VALUE], [0, 0.125], false), 2 ** 1021)
    })

    test('a bad sample reports signal, field and scope before upload and does not poison a seek', () => {
        for (const expr of ['1 / (time - 0.5)', '1 % (time - 0.5)', 'map(time, from: [0.5, time])']) {
            const { tree, bindings } = scene(`light(type: "point", pos: [${expr}, 1, 1])`)
            assert.ok(Object.isFrozen(bindings[0].descriptor) && Object.isFrozen(bindings[0].descriptor.args))
            const initial = tree.lights[0].position[0]
            assert.throws(() => evaluateBindings(bindings, 0.5), e =>
                e.code === 'ERR_SCENE_SIGNAL_RANGE' && /light\[0\]\.pos: .*at line 2 col/.test(e.message))
            evaluateBindings(bindings, 0)
            assert.equal(tree.lights[0].position[0], initial)
        }
    })

    test('a refused scene sample keeps the last complete light and transform until the next seek', () => {
        for (const [fields, diagnostic] of [
            ['pos: [time, 1 / (time - 0.5), 3]', /light\[0\]\.pos: .*non-finite/],
            ['pos: [time, 1, 3], intensity: 0.375 - time', /light\[0\]\.intensity evaluated below minimum/]
        ]) {
            const { tree, bindings } = scene(`mesh("box", pos: [time, 0, 0]), light(type: "point", ${fields})`)
            const [mesh] = tree.getMeshNodes()
            const [light] = tree.lights
            const values = () => [mesh.position[0], mesh.getWorldMatrix()[12], ...light.position, light.intensity]
            evaluateBindings(bindings, 0.25)
            const before = values()
            assert.throws(() => evaluateBindings(bindings, 0.5), diagnostic)
            assert.deepEqual(values(), before)
            evaluateBindings(bindings, 0.125)
            assert.deepEqual(values().slice(0, 3), [0.125, 0.125, 0.125])
        }
    })

    test('camera signals coexist with normalized descriptors and preserve the last valid camera on refusal', () => {
        const { compiled } = scene('camera(pos: [map(time, to: [-1, 1]), osc(type: saw, min: 1 / 4), 5], fov: 50 + 1 / (time - 0.5))')
        const renderer = new CanvasRenderer()
        renderer._pipeline = Object.create(Pipeline.prototype)
        renderer._commitProgramCamera(compileProgramCamera(compiled))
        assert.equal(renderer._preflightCamera(0.25), null)
        assert.equal(renderer.camera.fov, 46)
        assert.deepEqual(renderer.camera.pos, [-0.5, -12.5, 5])
        const before = renderer.camera.toJSON()
        const refusal = renderer._preflightCamera(0.5)
        assert.equal(refusal.code, 'ERR_CAMERA_REFUSED')
        assert.match(refusal.message, /fov.*non-finite/)
        assert.deepEqual(renderer.camera.toJSON(), before)
        assert.equal(renderer._preflightCamera(0.75), null)
        assert.equal(renderer.camera.fov, 54)
    })

    test('camera descriptor resolver errors still propagate unchanged', () => {
        const { compiled } = scene('camera(fov: osc(type: saw))')
        const renderer = new CanvasRenderer()
        const failure = new Error('descriptor resolution failed')
        renderer._pipeline = { resolveUniformValue: () => { throw failure } }
        assert.throws(() => renderer._commitProgramCamera(compileProgramCamera(compiled)), err => err === failure)
    })

    test('HSL turns and colorMix transfer to linear RGB once', () => {
        function rgb(expr, phase = 0) {
            const { tree, bindings } = scene('background: ' + expr)
            evaluateBindings(bindings, phase)
            return tree.settings.background
        }
        const near = (v, expected) => v.forEach((c, i) => approx(c, expected[i]))
        near(rgb('hsl()'), [1, 0, 0])
        near(rgb('hsl(h: time - 1, s: 2)', 1 / 3), [0, 1, 0])
        near(rgb('hsl(l: 2)'), [1, 1, 1])
        near(rgb('hsl(s: -1)'), Array(3).fill(0.21404114048223255))
        near(rgb('colorMix(#000, #fff)'), [0.5, 0.5, 0.5])
        for (const space of ['srgb', 'hsl']) {
            near(rgb(`colorMix(#000, #fff, space: "${space}", amount: time)`, 0.5), Array(3).fill(0.21404114048223255))
        }
        near(rgb('colorMix(#f00, #0ff, space: "hsl")'), [0.21404114048223255, 1, 0])
        near(rgb('colorMix(#0ff, #f00, space: "hsl")'), [0.21404114048223255, 0, 1])
        near(rgb('colorMix(hsl(h: 0.95), hsl(h: 0.05), space: "hsl")'), [1, 0, 0])
        near(rgb('colorMix([0.21404114, 0.21404114, 0.21404114], #00f, space: "hsl")'),
            [0.050876088, 0.050876088, 0.522521554])
        near(rgb('colorMix([4, 2, 0], #fff, amount: -1)'), [4, 2, 0])
        near(rgb('colorMix(#fff, #808080, amount: 2)'), Array(3).fill(0.2158605))
        near(rgb('colorMix([4, 2, 0], #fff, amount: time)', 0.5), [2.5, 1.5, 0.5])
    })

    test('colorMix keeps explicit alpha invalid through let substitution and saves', () => {
        for (const [declaration, expression] of [
            ['', 'colorMix(#ff0000ff, #fff)'],
            ['let shade = #ff0000ff', 'colorMix(shade, #fff)'],
            ['let tone = colorMix(#ff0000ff, #fff)', 'tone']
        ]) {
            const source = `search synth
${declaration}
scene(background: ${expression}, mesh("box")).write(o0)
render(o0)`
            const program = compile(source)
            assert.throws(() => compileScene(program), /Unsupported scene value 'Color'/)
            const saved = unparse(program)
            assert.match(saved, /#ff0000ff/)
            assert.throws(() => compileScene(compile(saved)), /Unsupported scene value 'Color'/)

            const rgb = compile(source.replace('#ff0000ff', '#ff0000'))
            assert.deepEqual(compileScene(rgb).settings.background, [1, 0.5, 0.5])
            assert.deepEqual(compileScene(compile(unparse(rgb))).settings.background, [1, 0.5, 0.5])
        }
    })

    test('HSL saturation survives near-black and near-white scene colors', () => {
        for (const [colors, expected] of [
            ['[0.000000000000000001, 0, 0], #00f', [0.21404114048223255, 0, 0.21404114048223255]],
            ['[2, 1.9999999999999993, 1.9999999999999993], [0, 0, 2]', [2, 0.41542333965674316, 2]]
        ]) {
            for (const amount of ['0.5', 'time']) {
                const { tree, bindings } = scene(`background: colorMix(${colors}, amount: ${amount}, space: "hsl")`)
                evaluateBindings(bindings, 0.5)
                tree.settings.background.forEach((v, i) => approx(v, expected[i], 1e-12))
            }
        }
    })

    test('in-range HSL retains the ordinary midpoint values', () => {
        for (const [a, b, expected] of [
            [[0, 0, 0], [1, 1, 1], Array(3).fill(0.21404114048223244)],
            [[1, 0, 0], [0, 1, 1], [0.21404114048223244, 1, 0]],
            [[0, 1, 1], [1, 0, 0], [0.21404114048223244, 0, 1]],
            [[1, 0, 0.0732389558784058], [1, 0.07323895587840537, 0], [1, 0, 6.874445972911186e-17]],
            [Array(3).fill(0.21404114), [0, 0, 1], [0.050876088119412584, 0.050876088119412584, 0.522521553359666]],
            [[0.13, 0.56, 0.25], [0.9, 0.002, 0.44], [0.0373907442590982, 0.08645030820900687, 0.7137792699044813]]
        ]) colorMix(a, b, 0.5, 'hsl').forEach((v, i) => approx(v, expected[i], 1e-12))
    })

    test('mixing identical finite HDR colors preserves the channels in every space', () => {
        const color = [Number.MAX_VALUE, 0.25, -Number.MAX_VALUE]
        for (const space of ['srgb', 'hsl', 'linear']) {
            assert.deepEqual(colorMix(color, [...color], 0.4, space), color)
        }
    })

    test('HDR endpoints in HSL retain the chromatic hue and produce finite, reversible colors', () => {
        for (const [a, b, expected] of [
            [[2, 1, 1], [0, 0, 0], [0.7531698680821839, 0.07037913455866344, 0.07037913455866344]],
            [[2.537155239391517, 0.21404114048223255, 0.21404114048223255], [1, 1, 1],
                [1.6659398809545145, 0.5225215539683925, 0.5225215539683925]]
        ]) {
            const mix = (x, y, t) => `colorMix([${x}], [${y}], amount: ${t}, space: "hsl")`
            const live = scene('background: ' + mix(a, b, 'time'))
            const at = phase => {
                evaluateBindings(live.bindings, phase)
                return [...live.tree.settings.background]
            }
            assert.deepEqual(at(0), a)
            assert.deepEqual(at(1), b)
            const midpoint = at(0.5)
            midpoint.forEach((v, i) => approx(v, expected[i], 1e-12))
            assert.ok(midpoint.every(Number.isFinite))
            assert.ok(midpoint[0] > midpoint[1] && midpoint[1] === midpoint[2])
            assert.deepEqual(scene('background: ' + mix(a, b, 0.5)).tree.settings.background, midpoint)
            assert.deepEqual(scene('background: ' + mix(b, a, 0.5)).tree.settings.background, midpoint)
        }
    })

    test('simplex agrees with independent vectors, including seed zero and adjacent uint32 seeds', () => {
        assert.deepEqual(latticeOffset(0), [46, 18, 214])
        assert.equal(cornerHash(latticeOffset(0), [0, 0, 0]), 57)
        assert.deepEqual(latticeOffset(4294967294), [280, 61, 261])
        assert.deepEqual(latticeOffset(4294967295), [40, 67, 284])
        assert.ok(SIGNAL_GOLDENS.length >= 32)
        for (const [x, y, z, seed, expected, pin] of SIGNAL_GOLDENS) {
            assert.equal(referenceNoise(x, y, z, seed), expected)
            const v = snoise(x, y, z, seed)
            approx(v, expected)
            assert.equal(Math.round((v + 1) * 127.5), pin)
        }
        assert.equal(scalar('snoise(time)', 0.3), scalar('snoise(0.3, seed: 0)', 0))
        for (const seed of [0, 4294967294, 4294967295]) {
            const { tree, bindings } = scene(`light(type: "point", pos: [snoise(time, seed: ${seed}), 0, 0])`)
            const samples = new Set()
            for (const t of [0.125, 0.0625, 0.75, 0.125]) {
                evaluateBindings(bindings, t)
                const v = tree.lights[0].position[0]
                assert.equal(v, referenceNoise(t, 0, 0, seed))
                samples.add(v)
            }
            assert.equal(samples.size, 3)
        }
    })

    test('simplex rejects missing lattice components, invalid seeds and overflowing cells', () => {
        const base = Object.setPrototypeOf([1, 3, 2], Object.create(Array.prototype, { 1: { value: 3 } }))
        delete base[1]
        assert.throws(() => cornerHash(base, [0, 0, 0]), TypeError)
        assert.throws(() => cornerHash([1, 2, 3], [1, 0]), TypeError)
        assert.throws(() => latticeOffset(Infinity), RangeError)
        assert.deepEqual(latticeOffset(), latticeOffset(0))
        assert.throws(() => snoise(1.8e38, 1.8e38, 1.8e38, 1), RangeError)
    })

    test('simplex is continuous where all three local coordinates are equal', () => {
        const step = 2 ** -17
        const points = [
            [0, 0, 0], [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, 0, 1], [2, -1, 0],
            [0.5, 0.5, 0.5], [0.5, -1.5, 2.5], [1 / 6, 1 / 6, 1 / 6]
        ]
        for (const point of points) {
            for (const seed of [0, 5, 17, 4294967295]) {
                const at = snoise(...point, seed)
                for (const axis of [0, 1, 2]) {
                    for (const side of [step, -step]) {
                        const beside = snoise(...point.map((v, i) => i === axis ? v + side : v), seed)
                        approx(at, beside, 1e-3, `snoise(${point}, seed: ${seed}) on axis ${axis}`)
                    }
                }
            }
        }
        // The start of a linear path and the four such points of a circle around the origin.
        for (const call of ['snoise(time, seed: 5)', 'snoise(cos(2 * Math.PI * time), y: sin(2 * Math.PI * time), seed: 5)']) {
            for (const t of call.includes('cos') ? [0, 0.25, 0.5, 0.75] : [0]) {
                approx(scalar(call, t), scalar(call, t + step), 1e-3, `${call} at ${t}`)
            }
        }
    })

    test('lattice binders are independent of sibling iterators and preserve both position endpoints', () => {
        const source = fs.readFileSync(new URL('./fixtures/scene-composition/signals-periodic.dsl', import.meta.url), 'utf8')
        const lattice = waveViews(source).find(view => view.name === 'wave-lattice').dsl
        const sibling = 'iterate(i: 3, mesh("box", id: "sibling", pos: [i.index, i.pos, i.count])),'
        for (const rows of [2, 4]) {
            const scene = lattice.replace('j: 4', 'j: ' + rows).replace('group(scale:', sibling + '\n  group(scale:')
            const { tree, bindings } = buildBoundScene(scene)
            for (const t of [0, 0.25, 1, 0.25]) {
                evaluateBindings(bindings, t)
                tree.expandReplicatedInstances(t)
                const cells = tree.getById('cell').instances
                assert.equal(cells.length, 6 * rows)
                for (const [slot, cell] of cells.entries()) {
                    const i = Math.floor(slot / rows)
                    const j = slot % rows
                    assert.deepEqual(cell.indexPath, [i, j])
                    approx(cell.worldMatrix[12], -1.8 + 3.6 * i / 5)
                    approx(cell.worldMatrix[13], -1.6 + 3.2 * j / (rows - 1))
                    approx(cell.worldMatrix[5], 1 + 0.4 * Math.sin(2 * Math.PI * (t + i / 6 - j / rows)))
                    approx(cell.roughness, 0.5 + 0.3 * Math.cos(2 * Math.PI * (t - j / rows)))
                    const color = hsl(i / 6, 0.8, 0.4 + 0.25 * j / (rows - 1))
                    color.forEach((v, c) => approx(cell.baseColor[c], v))
                }
                assert.deepEqual(tree.getById('sibling').instances.map(s => [...s.worldMatrix.slice(12, 15)]),
                    [[0, 0, 3], [1, 0.5, 3], [2, 1, 3]])
            }
        }
    })

    test('a traveling wave changes scale and roughness per spoke under one shared light', () => {
        const dsl = fs.readFileSync(new URL('./fixtures/scene-composition/signals-periodic.dsl', import.meta.url), 'utf8')
        for (const count of [1, 12, 24]) {
            const { tree, bindings } = buildBoundScene(dsl.replace('i: 24', 'i: ' + count))
            evaluateBindings(bindings, 0)
            tree.expandReplicatedInstances(0)
            const spokes = tree.getById('spoke').instances
            assert.equal(spokes.length, count)
            assert.equal(tree.lights.length, 1)
            const colors = spokes.map(s => [...s.baseColor])
            assert.equal(new Set(colors.map(c => c.join(','))).size, count)
            for (const t of [0, 0.25, 0.5, 1, 0.125, 0.25]) {
                evaluateBindings(bindings, t)
                tree.expandReplicatedInstances(t)
                approx(tree.lights[0].intensity, 1.5 + 0.5 * Math.cos(2 * Math.PI * t))
                for (const [i, spoke] of tree.getById('spoke').instances.entries()) {
                    const a = 2 * Math.PI * i / count
                    const phase = 2 * Math.PI * t - a
                    const m = spoke.worldMatrix
                    const scale = 1 + 0.4 * Math.sin(phase)
                    approx(m[12], 1.7 * Math.cos(a))
                    approx(m[13], 1.7 * Math.sin(a))
                    approx(m[0], scale * Math.cos(a))
                    approx(m[1], scale * Math.sin(a))
                    approx(spoke.roughness, 0.5 + 0.3 * Math.cos(phase))
                    assert.deepEqual([...spoke.baseColor], colors[i])
                }
            }
        }
    })

    test('unwrapped periodic endpoints, one-sided slopes, excursion and seek history', () => {
        const dsl = fs.readFileSync(new URL('./fixtures/scene-composition/signals-periodic.dsl', import.meta.url), 'utf8')
        const { tree, bindings } = buildBoundScene(dsl)
        const sample = phase => {
            evaluateBindings(bindings, phase)
            return [...tree.getById('wave').position, tree.getById('wave').scale[0], tree.getById('orbit').position[1]]
        }
        const start = sample(seamFrameTime(0, 600, 0))
        const end = sample(seamFrameTime(600, 600, 0))
        start.forEach((v, i) => approx(end[i], v))
        const quarter = sample(0.25)
        approx(quarter[1], -1.2)
        approx(quarter[3], 1.4)
        assert.notEqual(quarter[4], start[4])
        for (const phase of [0.5, 0.875, 0.75, 0, 1]) assert.equal(sample(phase)[2], 0)
        assert.deepEqual(sample(0.25), quarter)
        const slope = -1.2 * 2 * Math.PI
        for (const t of [0, 1]) for (const sign of [-1, 1]) {
            const error = h => Math.abs((sample(t + sign * h)[1] - sample(t)[1]) / (sign * h) - slope)
            assert.ok(error(1 / 1200) < 0.26 * error(1 / 600))
        }
    })

    test('motion controls distinguish a closed path from a freeze, a wrapped ramp and open noise', () => {
        const check = expr => {
            const { tree, bindings } = scene(`light(type: "point", pos: [${expr}, 0, 0])`)
            const x = t => {
                evaluateBindings(bindings, t)
                return tree.lights[0].position[0]
            }
            assert.ok(Math.abs(x(0) - x(1)) < 1e-6, 'open path')
            assert.ok(Math.abs(x(0.25) - x(0)) > 0.01, 'frozen')
            assert.ok(Math.abs(x(1 - 1 / 600) - x(1)) < 0.05, 'discontinuous')
        }
        check('sin(-2 * Math.PI * time)')
        check('snoise(0.25 + cos(2 * Math.PI * time), y: 0.5 + sin(2 * Math.PI * time), seed: 17)')
        assert.throws(() => check('0 * time'), /frozen/)
        assert.throws(() => check('fract(time)'), /discontinuous/)
        assert.throws(() => check('snoise(time)'), /open path/)
    })

    test('the same periodic driver replays equal tick histories without resetting state at a wrap or seek', () => {
        const { tree, bindings } = scene('light(type: "point", pos: [cos(2 * Math.PI * time), 0, 0])')
        const clock = new SimulationClock(10)
        let state = 0
        const advance = t => {
            const tick = clock.advance(t, { stopped: true })
            for (const step of tick.steps) {
                evaluateBindings(bindings, clock.stepTime(step))
                state += tree.lights[0].position[0]
            }
            return tick
        }
        const history = () => {
            advance(598 / 600)
            advance(599 / 600)
            assert.deepEqual(advance(0).steps, [600])
            return state
        }
        const first = history()
        assert.ok(first > 2.99)
        clock.seek(0.25)
        assert.deepEqual(advance(0.25).steps, [])
        assert.equal(state, first)
        assert.equal(advance(0.5).discontinuity, true)
        const paused = state
        assert.deepEqual(advance(0.5).steps, [])
        assert.equal(state, paused)
        clock.markEdit()
        const edit = advance(0.5)
        assert.equal(edit.edit, true)
        assert.deepEqual(edit.steps, [301])
        assert.equal(clock.lastStep, 300)
        approx(state, paused + Math.cos(2 * Math.PI * 301 / 600))
        clock.reset()
        state = 0
        assert.equal(history(), first)
    })
})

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

describe('Scene iterate() binder math, closed circle, ring of rings, and bindings', () => {
    const expandFirst = (ir) => {
        const tree = SceneTree.fromIR(ir)
        const [copies] = tree.expandReplicatedInstances().values()
        return { tree, copies }
    }

    test('exact index, pos, and count at counts 1, 2, 5, and 12 (open ramp includes endpoints)', () => {
        for (const n of [1, 2, 5, 12]) {
            const ir = compileScene(compile(`search synth\nscene(iterate(i: ${n}, mesh("box", pos: [i.index, i.pos, i.count]))).write(o0)\nrender(o0)`))
            const { copies } = expandFirst(ir)
            assert.equal(copies.length, n)
            for (let k = 0; k < n; k++) {
                const expectedPos = n === 1 ? 0 : k / (n - 1)
                assert.deepEqual(copies[k].indexPath, [k])
                assert.equal(copies[k].worldMatrix[12], k)
                approx(copies[k].worldMatrix[13], expectedPos, 1e-6, `count=${n} copy=${k} pos`)
                assert.equal(copies[k].worldMatrix[14], n)
            }
            if (n === 1) {
                assert.equal(copies[0].worldMatrix[13], 0, 'count 1 pos is 0')
            } else {
                assert.equal(copies[0].worldMatrix[13], 0, 'open ramp starts at 0')
                assert.equal(copies[n - 1].worldMatrix[13], 1, 'open ramp ends at 1')
            }
        }
    })

    test('closed circle using 360 * i.index / i.count has unique centers and equal gaps across the wrap', () => {
        const n = 8
        const radius = 2.5
        const ir = compileScene(compile(`search synth
scene(
  iterate(i: ${n},
    group(
      rot: [0, 360 * i.index / i.count, 0],
      mesh("box", pos: [${radius}, 0, 0])
    )
  )
).write(o0)
render(o0)`))
        const { copies } = expandFirst(ir)
        assert.equal(copies.length, n)
        const centers = copies.map(rec => [rec.worldMatrix[12], rec.worldMatrix[13], rec.worldMatrix[14]])
        const seen = new Set()
        for (const c of centers) {
            approx(Math.hypot(c[0], c[2]), radius, 1e-5, 'circle radius')
            approx(c[1], 0, 1e-6, 'circle y')
            const key = `${Math.round(c[0] * 1000)},${Math.round(c[2] * 1000)}`
            assert.ok(!seen.has(key), `duplicate center ${key}`)
            seen.add(key)
        }
        const expectedChord = 2 * radius * Math.sin(Math.PI / n)
        for (let k = 0; k < n; k++) {
            const a = centers[k]
            const b = centers[(k + 1) % n]
            const gap = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
            approx(gap, expectedChord, 1e-5, `chord ${k} -> ${(k + 1) % n}`)
        }
    })

    test('ring of rings: changing inner count leaves outer transforms and ring centers unchanged', () => {
        const makeRingOfRings = (innerCount) => compileScene(compile(`search synth
scene(
  iterate(outer: 6,
    group(
      rot: [0, 360 * outer.index / outer.count, 0],
      group(
        pos: [1.35 + outer.pos * 0.85, 0, 0],
        iterate(inner: ${innerCount},
          group(
            rot: [0, 360 * inner.index / inner.count, 0],
            mesh("box", id: "ring_node", pos: [0.38, 0, 0])
          )
        )
      )
    )
  )
).write(o0)
render(o0)`))

        const ringCentroids = (ir, innerCount) => {
            const { copies } = expandFirst(ir)
            assert.equal(copies.length, 6 * innerCount)
            const centroids = []
            for (let o = 0; o < 6; o++) {
                let sx = 0, sy = 0, sz = 0
                for (let k = 0; k < innerCount; k++) {
                    const rec = copies[o * innerCount + k]
                    assert.deepEqual(rec.indexPath, [o, k])
                    sx += rec.worldMatrix[12]
                    sy += rec.worldMatrix[13]
                    sz += rec.worldMatrix[14]
                }
                centroids.push([sx / innerCount, sy / innerCount, sz / innerCount])
            }
            return centroids
        }

        const c5 = ringCentroids(makeRingOfRings(5), 5)
        const c9 = ringCentroids(makeRingOfRings(9), 9)
        const c3 = ringCentroids(makeRingOfRings(3), 3)
        for (let o = 0; o < 6; o++) {
            const expectedRadius = 1.35 + (o / 5) * 0.85
            approx(Math.hypot(c5[o][0], c5[o][2]), expectedRadius, 1e-5, `outer[${o}] radius`)
            for (let axis = 0; axis < 3; axis++) {
                approx(c9[o][axis], c5[o][axis], 1e-5, `outer[${o}][${axis}] inner 5 vs 9`)
                approx(c3[o][axis], c5[o][axis], 1e-5, `outer[${o}][${axis}] inner 5 vs 3`)
            }
        }
    })

    test('group material inheritance, child override, and negative-determinant cull split inside iterate()', () => {
        const src = `search synth
gradient().write(o1)
scene(
  iterate(i: 4,
    group(
      pos: [i.index * 2, 0, 0],
      scale: [-1 + 2 * i.index, 1, 1],
      mesh("box", id: "inh"),
      mesh("sphere", id: "ovr").material(solid(color: [0.9, i.pos, 0.1]).pbr(metallic: 0.75, roughness: 0.2).emit(strength: i.pos))
    ).material(solid(color: [i.pos, 0.4, 1 - i.pos]).pbr(metallic: i.pos, roughness: 0.3))
  )
).write(o0)
render(o0)`
        const ir = compileScene(compile(src))
        const tree = SceneTree.fromIR(ir)
        tree.expandReplicatedInstances()
        const inh = tree.getById('inh')
        const ovr = tree.getById('ovr')
        assert.equal(inh.instances.length, 4)
        assert.equal(ovr.instances.length, 4)
        approx(inh.instances[0].baseColor[0], 0, 1e-6)
        approx(inh.instances[3].baseColor[0], 1, 1e-6)
        approx(inh.instances[3].metallic, 1, 1e-6)
        approx(ovr.instances[2].baseColor[1], 2 / 3, 1e-6)
        approx(ovr.instances[3].emission, 1, 1e-6)

        // Copy 0 has scale.x = -1 (det < 0), copies 1..3 have scale.x = 1, 3, 5 (det > 0)
        const handle = { meshId: 'box_h', texWidth: 8, texHeight: 8, vertexCount: 36 }
        const plan = planInstancedBatches([{
            node: inh,
            handle,
            material: { baseColor: [1, 1, 1], uvScale: [1, 1], uvOffset: [0, 0], metallic: 0, roughness: 1, emission: 0, albedoSurface: null },
            instances: inh.instances
        }])
        assert.equal(plan.totalInstances, 4)
        assert.equal(plan.draws.length, 2, 'neg-det copy 0 splits into front cull draw while copies 1..3 keep back cull')
        assert.deepEqual(plan.draws.map(d => [d.cullMode, d.instanceCount]), [['back', 3], ['front', 1]])
    })

    test('live bindings and audio discovery inside and around iterate() preserve IR immutability and publish only complete frames', () => {
        const src = `search synth
scene(
  group(id: "rig", pos: [osc(type: saw), 0, 0], scale: [osc(type: saw, min: 0, max: 1), 1, 1],
    iterate(i: 3,
      mesh("box", id: "live_box", pos: [i.index, audio(band: low, name: "Desk Mic", channel: 2), 0])
        .material(solid(color: [i.pos, audio(band: raw, name: "Desk Mic", channel: 2), 0.5]))
    )
  )
).write(o0)
render(o0)`
        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const ir = compileScene(compiled)
        const tree = SceneTree.fromIR(ir)
        const bindings = collectBindings(tree)
        assert.equal(bindings.length, 4, 'hoisted rig pos/scale + template audio pos/color once per template')

        // Audio discovery deduplicates across expanded instances and keeps IR intact
        const pipe = Object.create(Pipeline.prototype)
        pipe.graph = { passes: [], camera: null, sceneIR: ir }
        const reqs = pipe.getAudioInputRequirements()
        assert.equal(reqs.selected.length, 1)
        assert.deepEqual(reqs.selected[0], { id: null, name: 'Desk Mic', channel: 2, needsRaw: true })

        // At t=0, rig scale.x = 0 -> evaluateBindings catches singular parent immediately
        assert.throws(
            () => evaluateBindings(bindings, 0),
            /rig\.scale.*singular/i
        )

        // At t=0.5, rig scale.x = 0.5 -> valid plan succeeds
        evaluateBindings(bindings, 0.5)
        tree.expandReplicatedInstances()
        const box = tree.getById('live_box')
        const handle = { meshId: 'box_h', texWidth: 8, texHeight: 8, vertexCount: 36 }
        const mat = { baseColor: [1, 1, 1], uvScale: [1, 1], uvOffset: [0, 0], metallic: 0, roughness: 1, emission: 0, albedoSurface: null }
        const validPlan = planInstancedBatches([{ node: box, handle, material: mat, instances: box.instances }])
        assert.equal(validPlan.totalInstances, 3)
        assert.equal(validPlan.draws.length, 1)

        // Live per-instance singular scale at t=0 rejected by expandReplicatedInstances before mutating previous valid frame
        const liveInst = buildBoundScene(`search synth
scene(
  iterate(i: 2,
    mesh("box", id: "live_inst", pos: [i.index, 0, 0], scale: [osc(type: saw, min: 0, max: 1), 1, 1])
  )
).write(o0)
render(o0)`)
        evaluateBindings(liveInst.bindings, 0.5)
        liveInst.tree.expandReplicatedInstances()
        const instNode = liveInst.tree.getById('live_inst')
        const publishedValid = instNode.instances
        assert.equal(publishedValid.length, 2)

        evaluateBindings(liveInst.bindings, 0)
        assert.throws(
            () => liveInst.tree.expandReplicatedInstances(),
            /live_inst.*\[0\].*scale.*zero/i
        )
        assert.equal(instNode.instances, publishedValid, 'failed live frame must leave previously published instances untouched')

        evaluateBindings(liveInst.bindings, 0.5)
        liveInst.tree.expandReplicatedInstances()
        assert.equal(planInstancedBatches([{ node: instNode, handle, material: mat, instances: instNode.instances }]).totalInstances, 2)
    })

    test('the targets of bindings get back the values that they had, without evaluating them again', () => {
        const build = source => {
            const tree = SceneTree.fromIR(compileScene(compile(`search synth\nscene(${source}).write(o0)\nrender(o0)`)))
            return { tree, bindings: collectBindings(tree) }
        }
        const { tree, bindings } = build(`ambient: time, fog(mode: "linear", near: 1, far: 0.5 + time * 4),
  light(type: "directional", dir: [1, -1 - time, 0.5], color: [time, 1, 0.5], intensity: 1 + time), light(type: "point", pos: [time, 2, 0]),
  mesh("box", id: "leader", pos: [4 * time, 0, 0], rot: [0, 90 * time, 0]).material(solid(color: [time, 0.5, 0.5]).pbr(roughness: 0.2 + 0.5 * time))`)
        const leader = tree.getById('leader')
        const seen = () => {
            tree.updateWorldMatrices()
            return JSON.stringify([tree.settings, tree.fog, tree.lights.map(({ color, direction, position, intensity }) => [color, direction, position, intensity]),
                tree.materials, leader.position, leader.rotation, Array.from(leader.getWorldMatrix())])
        }
        evaluateBindings(bindings, 0.5)
        const before = seen()
        const giveBack = keepBindingValues(bindings)
        evaluateBindings(bindings, 0.75)
        assert.deepEqual([leader.position[0], leader.rotation[1], tree.fog.far, tree.settings.ambient], [3, 67.5, 3.5, 0.75])
        assert.notEqual(seen(), before)
        giveBack()
        assert.equal(seen(), before)
        // The fog of phase 0 is refused. A scene that never drew there gets its values back all the same.
        const late = build('fog(mode: "linear", near: 1, far: 0.5 + time * 4), light(), mesh("box")')
        const far = late.tree.fog.far
        const back = keepBindingValues(late.bindings)
        evaluateBindings(late.bindings, 0.75)
        assert.equal(late.tree.fog.far, 3.5)
        // A repeated binding must restore the value before the first write.
        assert.throws(() => evaluateBindings([...late.bindings, ...late.bindings], 0), /fog/i)
        assert.equal(late.tree.fog.far, 3.5)
        back()
        assert.equal(late.tree.fog.far, far)
        assert.throws(() => evaluateBindings(late.bindings, 0), /fog/i)
    })

    test('a refused cubemap export leaves the copies that the last frame published', async () => {
        for (const refusedBy of ['the budget', 'the camera']) {
            const tree = SceneTree.fromIR(compileScene(compile(`search synth
scene(light(), iterate(i: 3, mesh("box", id: "ball", pos: [4 * time * i.index, 1, 0]))).write(o0)
render(o0)`)))
            const refusal = new Error(`refused by ${refusedBy}`)
            const renderer = Object.assign(new CanvasRenderer({}), {
                _isScene: true, _sceneTree: tree, _sceneBindings: [], _pipeline: {},
                _sceneRenderer: {
                    checkCubemapBudget() {
                        tree.expandReplicatedInstances()
                        if (refusedBy === 'the budget') throw refusal
                    }
                },
                _preflightCamera: () => refusal
            })
            const ball = tree.getById('ball')
            const second = () => Array.from(ball.instances[1].worldMatrix.slice(12, 15))
            // Before the first frame there are none.
            await assert.rejects(renderer.renderCubemap({ time: 0.75 }), refusal)
            assert.equal('instances' in ball, false)

            renderer._setScenePhase(0.25)
            tree.expandReplicatedInstances()
            const published = ball.instances
            assert.deepEqual(second(), [1, 1, 0])
            for (let i = 0; i < 2; i++) {
                await assert.rejects(renderer.renderCubemap({ time: 0.75 }), refusal)
                assert.deepEqual([ball.instances === published, second()], [true, [1, 1, 0]], 'a host that follows a copy sees the last frame')
            }
            renderer._setScenePhase(0.5)
            tree.expandReplicatedInstances()
            assert.deepEqual([ball.instances === published, second(), Array.from(published[1].worldMatrix.slice(12, 15))], [false, [2, 1, 0], [1, 1, 0]])
        }
    })

    test('iterate() binders compose through shared signals.js with time, math, map, snoise, hsl, colorMix, and CanvasRenderer phase', () => {
        const src = `search synth
scene(
  iterate(i: 4,
    mesh(
      "box",
      id: "sig_iter",
      pos: [
        sin(2 * Math.PI * (time + i.pos)),
        map(i.pos, [0, 1], [-2, 2]) + (i.index % 2),
        snoise(i.pos, time, 0, seed: 7)
      ]
    ).material(
      solid(color: hsl(fract(i.pos + time), 0.8, 0.5))
        .pbr(metallic: i.pos, roughness: 0.25)
    )
  )
).write(o0)
render(o0)`
        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const ir = compileScene(compiled)
        const tree = SceneTree.fromIR(ir)
        const bindings = collectBindings(tree)
        // Every animated component depends on binder i, so none are hoisted onto the template node.
        assert.equal(bindings.length, 0)

        // Drive phase via CanvasRenderer._advanceSceneState even with zero template bindings.
        const renderer = new CanvasRenderer({ width: 8, height: 8 })
        renderer._sceneTree = tree
        renderer._sceneBindings = bindings
        for (const phase of [0, 0.25, 0.5]) {
            renderer._advanceSceneState(phase * 1000, phase)
            tree.expandReplicatedInstances()
            const mesh = tree.getById('sig_iter')
            assert.equal(mesh.instances.length, 4)
            for (let k = 0; k < 4; k++) {
                const pos = k / 3
                const rec = mesh.instances[k]
                approx(rec.worldMatrix[12], Math.sin(2 * Math.PI * (phase + pos)), 1e-5, `x@${phase}[${k}]`)
                approx(rec.worldMatrix[13], (-2 + 4 * pos) + (k % 2), 1e-5, `y@${phase}[${k}]`)
                approx(rec.worldMatrix[14], snoise(pos, phase, 0, 7), 1e-5, `z@${phase}[${k}]`)
                const expectedHue = (pos + phase) - Math.floor(pos + phase)
                const expectedRgb = hsl(expectedHue, 0.8, 0.5)
                for (let c = 0; c < 3; c++) {
                    approx(rec.baseColor[c], expectedRgb[c], 1e-5, `rgb[${c}]@${phase}[${k}]`)
                }
            }
        }

        // colorMix() with binder amount and mixed iterate/replicate with live binder+time translation
        const mixIr = compileScene(compile(`search synth
scene(
  iterate(i: 2,
    replicate(copies: 2, translation: [1 + sin(2 * Math.PI * (time + i.pos)), 0, 0],
      mesh("box", id: "mix_box").material(solid(color: colorMix(#ff0000, #0000ff, amount: i.pos, space: "hsl")))
    )
  )
).write(o0)
render(o0)`))
        const mixTree = SceneTree.fromIR(mixIr)
        assert.equal(collectBindings(mixTree).length, 0)
        mixTree.expandReplicatedInstances(0.25)
        const mixCopies = mixTree.getById('mix_box').instances
        assert.equal(mixCopies.length, 4)
        // i=0 (i.pos=0): sin(pi/2)=1 -> translation.x=2; copy 1 at x=2
        approx(mixCopies[1].worldMatrix[12], 2, 1e-5)
        // i=1 (i.pos=1): sin(5*pi/2)=1 -> translation.x=2; red->blue endpoint colors
        approx(mixCopies[0].baseColor[0], 1, 1e-5)
        approx(mixCopies[0].baseColor[2], 0, 1e-5)
        approx(mixCopies[2].baseColor[0], 0, 1e-5)
        approx(mixCopies[2].baseColor[2], 1, 1e-5)

        // Partial evaluation catches static binder division-by-zero even inside a time expression
        assert.throws(
            () => compileScene(compile('search synth\nscene(iterate(i: 2, mesh("box", pos: [time + 1 / i.index, 0, 0]))).write(o0)\nrender(o0)')),
            /\[0\].*non-finite/i
        )

        // Runtime binder+time singular scale leaves previously published frame untouched
        const singIr = compileScene(compile('search synth\nscene(iterate(i: 2, mesh("box", id: "st", scale: [time + i.index, 1, 1]))).write(o0)\nrender(o0)'))
        const singTree = SceneTree.fromIR(singIr)
        singTree.expandReplicatedInstances(0.5)
        const good = singTree.getById('st').instances
        assert.equal(good.length, 2)
        assert.throws(
            () => singTree.expandReplicatedInstances(0),
            /st.*\[0\].*scale.*zero/i
        )
        assert.equal(singTree.getById('st').instances, good)
    })

    test('computeFogWeight linear mode handles extreme finite spans without NaN (GAP-725)', () => {
        const extreme = { mode: 'linear', near: -1e308, far: 1e308 }
        assert.equal(computeFogWeight(1e308, extreme), 1)
        assert.equal(computeFogWeight(-1e308, extreme), 0)
        assert.equal(computeFogWeight(0, extreme), 0.5)
        assert.equal(computeFogWeight(-1.5e308, extreme), 0)
        assert.equal(computeFogWeight(1.5e308, extreme), 1)
        assert.equal(computeFogWeight(5, { mode: 'linear', near: 1e308, far: -1e308 }), 0)
        assert.equal(computeFogWeight(NaN, extreme), 0)
        assert.equal(computeFogWeight(-Infinity, extreme), 0)
        assert.equal(computeFogWeight(Infinity, extreme), 0)
    })

    test('isSceneSignal and isAnimationDescriptor require own type, op, and args (GAP-759)', () => {
        for (const inherited of [
            Object.create({ type: 'SceneSignal', op: 'sin', args: [] }),
            Object.assign(Object.create({ op: 'sin', args: [] }), { type: 'SceneSignal' }),
            Object.assign(Object.create({ args: [] }), { type: 'SceneSignal', op: 'sin' }),
            Object.assign(Object.create({ op: 'sin' }), { type: 'SceneSignal', args: [] }),
        ]) {
            assert.equal(isSceneSignal(inherited), false)
            assert.equal(isAnimationDescriptor(inherited), false)
        }
        const own = { type: 'SceneSignal', op: 'sin', args: [] }
        assert.equal(isSceneSignal(own), true)
        assert.equal(isAnimationDescriptor(own), true)
    })
})

test('simplex lattice and gradients do not use inherited array methods', () => {
    const expected = snoise(0.125, -2, 0.75, 5)
    const { map, every } = Array.prototype
    const fail = () => { throw new Error('inherited simplex operation') }
    let offset, noise
    try {
        Array.prototype.map = Array.prototype.every = fail
        offset = latticeOffset(0)
        noise = snoise(0.125, -2, 0.75, 5)
    } finally {
        Array.prototype.map = map
        Array.prototype.every = every
    }
    assert.deepEqual(offset, [46, 18, 214])
    assert.equal(noise, expected)
})
