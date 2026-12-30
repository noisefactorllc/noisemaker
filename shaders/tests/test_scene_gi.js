import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { fileURLToPath } from 'node:url'

import { compile } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'
import { compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { createMeshGeometry } from '../src/geometry/primitives.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { EmitterSet, EMITTER_ROWS, isAreaLight, MAX_EMITTERS } from '../src/rendering/gi-emitters.js'
import { GiRenderer, guideSize } from '../src/rendering/gi-renderer.js'
import { giCubeGatherShader, giGatherShader } from '../src/rendering/gi-shaders.js'
import { GiLightingPrograms, OwnPrograms } from '../src/rendering/own-programs.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { CameraNode } from '../src/scene/camera.js'
import { countCopies, countGlowing, GiNode, GI_DEFAULTS, includeGiLayout } from '../src/scene/gi.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { binderSignal } from '../src/scene/signals.js'
import { AudioState, MidiState } from '../src/runtime/external-input.js'
import { SceneTree } from '../src/scene/tree.js'
import { BOX, GI_REFUSALS } from './helpers/scene-gi-refusals.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const program = (children, before = '') => `search synth, render\n${before}scene(\n  ${children}\n).write(o0)\nrender(o0)\n`
const ir = (children, before) => compileScene(compile(program(children, before)))

test('releasing an older scene preserves a replacement under the same program id', () => {
    const programs = new Map()
    const previous = new OwnPrograms({ programs })
    const current = new OwnPrograms({ programs })
    const install = (owner, id) => {
        const batch = { specs: new Map(), accept: [] }
        owner.plan(batch, id, {}, 1)
        programs.set(id, { id })
        batch.accept[0]()
    }
    install(previous, 'shared')
    install(previous, 'other')
    install(current, 'shared')
    assert.equal(previous.has('shared', 1), false)
    const released = []
    const release = id => { released.push(id); programs.delete(id) }
    previous.release(release)
    previous.release(release)
    assert.deepEqual(released, ['other'])
    assert.equal(current.has('shared', 1), true)
    current.release(release)
    assert.deepEqual(released, ['other', 'shared'])
})

function lightingBatch() {
    const programs = new Map()
    const released = []
    const lighting = new GiLightingPrograms({ programs, releaseProgram: program => released.push(program) },
        'scene_lighting_gi', GiLightingPrograms.nextGeneration())
    const plan = (counts, shadowed = false) => {
        const batch = { specs: new Map(), accept: [] }
        for (const count of counts) {
            lighting.plan(batch, count, shadowed, () => `lights ${count}`, [{ formats: ['rgba16f'] }])
        }
        return batch
    }
    const install = batch => {
        for (const [id, spec] of batch.specs) programs.set(id, spec)
        for (const accept of batch.accept) accept()
    }
    const select = count => {
        lighting.select(count)
        return programs.get(lighting.id)
    }
    return { lighting, programs, released, plan, install, select }
}

test('independent GI batches reserve different program IDs before either installs', () => {
    const { plan, install, select } = lightingBatch()
    const one = plan([1])
    const two = plan([2])
    install(one)
    install(two)
    assert.equal(select(1).fragment, 'lights 1')
    assert.equal(select(2).fragment, 'lights 2')
})

test('a GI batch assigns distinct light counts once and selects them without rebuilding', () => {
    for (const shadowed of [false, true]) {
        const { lighting, programs, plan, install, select } = lightingBatch()
        const first = lighting.id
        const batch = plan([2, 5, 2], shadowed)
        assert.deepEqual([...batch.specs.values()].map(spec => spec.fragment), ['lights 2', 'lights 5'])
        assert.equal(batch.specs.keys().next().value, first)
        assert.equal(lighting.plan(batch, 5, shadowed, () => assert.fail('rebuilt a pending count')), false)
        assert.equal(batch.accept.length, 1)
        assert.equal(programs.size, 0)
        install(batch)
        for (const count of [2, 5, 2]) assert.equal(select(count).fragment, `lights ${count}`)
        const hit = plan([5, 2], shadowed)
        assert.deepEqual([hit.specs.size, hit.accept.length], [0, 0])
    }
})

test('a GI batch refuses incompatible shadow layouts and excess counts before install', () => {
    for (const shadowed of [false, true]) {
        const { lighting, plan, install, select, released } = lightingBatch()
        install(plan([1], shadowed))
        const first = select(1)
        const batch = plan([1], shadowed)
        assert.throws(() => lighting.plan(batch, 1, !shadowed, () => assert.fail('mixed layouts')), /GI lighting.*shadow/)
        assert.throws(() => plan([2, 3, 4, 5, 6, 7, 8, 1, 9], shadowed), /GI lighting.*limit/)
        assert.equal(select(1), first)
        assert.deepEqual(released, [])
        install(plan([1, 2], !shadowed))
        assert.deepEqual(released, [first])
        assert.equal(select(1).fragment, 'lights 1')
        assert.equal(select(2).fragment, 'lights 2')
    }
})

test('a GI batch protects live hits only on install, in either planning order', () => {
    for (const counts of [[9, 1], [1, 9]]) {
        const { lighting, plan, install, programs, select, released } = lightingBatch()
        install(plan([1, 2, 3, 4, 5, 6, 7, 8]))
        const [first, second] = programs.values()
        const discarded = plan([10, 2])
        assert.equal(discarded.specs.size, 1)
        assert.throws(() => lighting.plan(discarded, 11, false, () => { throw new Error('shader failed') }), /shader failed/)
        const batch = plan(counts)
        assert.equal(batch.specs.size, 1)
        assert.equal(programs.size, 8)
        assert.deepEqual(released, [])
        install(batch)
        assert.deepEqual(released, [second])
        assert.equal(select(1), first)
        assert.equal(select(9).fragment, 'lights 9')
        assert.equal(programs.size, 8)
    }
})

test('joint GI planning stages shared programs once and includes means in either order', () => {
    const config = new GBufferConfig(64, 64)
    for (const mode of ['screen', 'world', 'full']) {
        for (const firstMean of [false, true]) {
            const programs = new Map()
            const gi = new GiRenderer({ programs }, 'glsl', mode)
            const batch = { specs: new Map(), accept: [] }
            const plan = (mean, count = 1) => gi.plan(config, count, false, true, batch, mean)
            const means = () => [...batch.specs.keys()].filter(id => id.startsWith('scene_gi_mean@'))
            plan(firstMean)
            const initial = new Map(batch.specs)
            const callbacks = batch.accept.length
            assert.equal(means().length, Number(firstMean))
            plan(!firstMean)
            plan(true)
            assert.equal(means().length, 1)
            assert.equal(batch.accept.length, callbacks + Number(!firstMean))
            for (const [id, spec] of initial) assert.equal(batch.specs.get(id), spec)
            const size = batch.specs.size
            plan(false, 2)
            assert.equal(batch.specs.size, size + (gi.world ? 2 : 1))
            assert.equal(gi.shadowed, false)
            for (const [id, spec] of batch.specs) programs.set(id, spec)
            for (const accept of batch.accept) accept()
            assert.equal(gi.shadowed, true)
            const hit = { specs: new Map(), accept: [] }
            gi.plan(config, 1, false, true, hit, true)
            assert.deepEqual([hit.specs.size, hit.accept.length], [0, 0])
            assert.throws(() => gi.plan(config, 1, false, false, hit, false), /GI lighting.*shadow/)
            assert.equal(gi.shadowed, true)
            assert.deepEqual([hit.specs.size, hit.accept.length], [0, 0])
        }
    }
})

test('replication budgets include the default GI pass only when enabled', () => {
    const scene = ir('replicate(copies: 2, mesh("box"))')
    const budget = gi => createReplicationPlan({ ...scene, gi }).budget
    const plain = budget(null).totalSubmittedVertices
    assert.ok(plain > 0)
    assert.equal(budget({}).totalSubmittedVertices, 2 * plain)
    assert.equal(budget({ intensity: 0 }).totalSubmittedVertices, plain)
})

test('GI ignores invalid descriptors and keeps animated fields', () => {
    const animation = { type: 'Oscillator', oscType: 1 }
    assert.equal(new GiNode({ radius: animation }).radius, animation)
    assert.equal(new GiNode({ intensity: [] }).intensity, GI_DEFAULTS.intensity)
    assert.equal(new GiNode({ radius: { type: 'Audio' } }).radius, GI_DEFAULTS.radius)
})

test('GI planning ignores inherited intensity, mesh and material properties', () => {
    assert.equal(includeGiLayout(null, Object.create({ intensity: 1, mode: 'world' }), false), null)
    const mesh = { type: 'mesh', meshType: 'box', material: 'm' }
    assert.equal(countCopies({ nodes: [Object.create(mesh)] }, () => true), 0)
    const glow = materials => countGlowing({ nodes: [mesh], materials }, () => true)
    assert.equal(glow(Object.create({ m: { emission: 1 } })), 0)
    assert.equal(glow({ m: Object.create({ emission: 1 }) }), 0)
    assert.equal(glow(Object.assign(Object.create(null), { m: { emission: 1 } })), 1)
})

test('glowing copies use the closest iterate binding when a name is shadowed', () => {
    const nodes = [
        { type: 'iterate', count: 2, binder: 'i', children: [1] },
        { type: 'iterate', count: 3, binder: 'i', children: [2] },
        { type: 'mesh', meshType: 'box', material: 0 }
    ]
    const materials = [{ emission: binderSignal('i', 'index') }]
    assert.equal(countGlowing({ nodes, materials }, () => true), 4)
})

function refusal(children, before) {
    try {
        ir(children, before)
    } catch (error) {
        return error
    }
    assert.fail(`compiled: ${children}`)
}

test('the renderer holds the shared light shaders of the pinned Hub tree, and Git does not', () => {
    const run = spawnSync(process.execPath, ['shaders/scripts/generate-light-kernel.mjs', '--check'], { cwd: root, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    const git = (...args) => spawnSync('git', [...args, 'shaders/src/rendering/light-kernel.js'], { cwd: root, encoding: 'utf8' })
    assert.equal(git('ls-files', '--').stdout, '')
    assert.equal(git('check-ignore', '--').status, 0)
})

test('gi() compiles to its fields, with a default for each', () => {
    assert.deepEqual(ir(`gi(), ${BOX}`).gi, { mode: 'screen', intensity: 1, radius: 10 })
    assert.deepEqual(ir(`gi(mode: "screen", intensity: 0.5, radius: 3), ${BOX}`).gi, { mode: 'screen', intensity: 0.5, radius: 3 })
    assert.deepEqual(ir(`gi(radius: 0.01, intensity: 0), ${BOX}`).gi, { mode: 'screen', intensity: 0, radius: 0.01 })
    assert.deepEqual(ir(`gi(radius: 100, intensity: 4), ${BOX}`).gi, { mode: 'screen', intensity: 4, radius: 100 })
})

test('a scene without gi() compiles to what it did before', () => {
    assert.equal(Object.hasOwn(ir(BOX), 'gi'), false)
    assert.equal(SceneTree.fromIR(ir(BOX)).gi, null)
})

test('a binder can still have the name gi', () => {
    for (const before of ['', 'gi(), ']) {
        const { nodes, gi } = ir(`${before}iterate(gi: 2, mesh("box", pos: [gi.index, 0, 0]))`)
        assert.deepEqual([nodes[0].binder, gi !== undefined], ['gi', before !== ''])
    }
})

test('gi() refuses each invalid program at its own place', () => {
    const wrong = []
    for (const [children, message, where, occurrence = 0, start] of GI_REFUSALS) {
        const error = refusal(children, start)
        assert.match(error.message, message, children)
        const source = program(children, start)
        let at = -1
        for (let i = 0; i <= occurrence; i++) at = source.indexOf(where, at + 1)
        const before = source.slice(0, at).split('\n')
        const place = `at line ${before.length} col ${before.at(-1).length + 1}`
        if (!error.message.endsWith(place)) wrong.push(`${children}: ${error.message}, expected ${place}`)
    }
    assert.deepEqual(wrong, [])
})

test('osc(), midi() and audio() drive intensity and radius over their ranges', () => {
    const tree = SceneTree.fromIR(ir(`gi(intensity: osc(type: oscKind.saw), radius: osc(type: oscKind.saw)), ${BOX}`))
    const bindings = collectBindings(tree)
    assert.deepEqual(bindings.map(({ scope, field, range }) => [scope, field, range.min, range.max]), [['gi', 'intensity', 0, 4], ['gi', 'radius', 0.01, 100]])
    for (const phase of [0, 0.5, 0.999]) {
        evaluateBindings(bindings, phase)
        assert.ok(Math.abs(tree.gi.intensity - phase * 4) < 0.02, `intensity ${tree.gi.intensity} at ${phase}`)
        assert.ok(Math.abs(tree.gi.radius - (0.01 + phase * 99.99)) < 0.4, `radius ${tree.gi.radius} at ${phase}`)
    }
    // A signal has no range of its own. Values outside the range of gi() are refused.
    const signals = collectBindings(SceneTree.fromIR(ir(`gi(intensity: 8 * time, radius: 200 * time + 0.01), ${BOX}`)))
    evaluateBindings(signals, 0.4)
    assert.throws(() => evaluateBindings(signals.slice(0, 1), 0.75), /gi\.intensity evaluated above maximum 4/)
    assert.throws(() => evaluateBindings(signals.slice(1), 0.75), /gi\.radius evaluated above maximum 100/)
    // [a source, and what the host gives for a level from 0 to 1]
    const sources = [
        ['midi(channel: 1, mode: midiMode.gateVelocity)', level => {
            const midi = new MidiState()
            midi.handleMessage(new Uint8Array([0x90, 60, Math.round(level * 127)]))
            return { midi, audio: null }
        }],
        ['audio(band: audioBand.low)', level => ({ midi: null, audio: Object.assign(new AudioState(), { low: level }) })]
    ]
    for (const [source, host] of sources) {
        const driven = SceneTree.fromIR(ir(`gi(intensity: ${source}, radius: ${source}), ${BOX}`))
        const inputs = collectBindings(driven)
        assert.equal(inputs.length, 2, source)
        for (const level of [0, 0.5, 1]) {
            evaluateBindings(inputs, 0, host(level))
            assert.ok(Math.abs(driven.gi.intensity - level * 4) < 0.02, `${source} at ${level} gives the intensity ${driven.gi.intensity}`)
            assert.ok(Math.abs(driven.gi.radius - (0.01 + level * 99.99)) < 0.5, `${source} at ${level} gives the radius ${driven.gi.radius}`)
        }
    }
})

test('gi() prints its written fields in one order and adds none', () => {
    const print = children => unparse(compile(program(children)))
    const text = print(`gi(radius: 3, mode: "screen", intensity: 0.5), ${BOX}`)
    assert.match(text, /gi\(mode: "screen", intensity: 0\.5, radius: 3\)/)
    assert.match(print(`gi(radius: 3), ${BOX}`), /gi\(radius: 3\)/)
    assert.match(print(`gi(), ${BOX}`), /gi\(\)/)
    assert.deepEqual(compileScene(compile(text)).gi, { mode: 'screen', intensity: 0.5, radius: 3 })
})

const add = (a, b, k = 1) => a.map((v, i) => v + b[i] * k)
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0)
const close = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} is not ${expected}`)

/** The emitters of a scene at a moment of its loop, as plain objects. */
function emitters(children, { phase = 0, origin = [0, 0, 0] } = {}) {
    const tree = SceneTree.fromIR(ir(`gi(), ${children}`))
    evaluateBindings(collectBindings(tree), phase)
    tree.signalPhase = phase
    if (tree.hasReplicateNodes) tree.expandReplicatedInstances(phase)
    const set = new EmitterSet().collect(tree.getMeshNodes(), tree.materials, origin)
    const row = (slot, r) => Array.from(set.data.subarray((r * MAX_EMITTERS + slot) * 4, (r * MAX_EMITTERS + slot) * 4 + 4))
    return {
        set,
        tree,
        list: Array.from({ length: set.count }, (_, slot) => {
            const rows = Array.from({ length: EMITTER_ROWS }, (_, r) => row(slot, r))
            return {
                id: set.owners[slot].node.id,
                copy: set.owners[slot].index,
                kind: ['sphere', 'box', 'panel', 'ring'][rows[0][3] % 4],
                textured: rows[0][3] >= 4,
                center: rows[0].slice(0, 3),
                radius: rows[1][3],
                axes: rows.slice(2).map(r => r.slice(0, 3)),
                radiance: rows[1].slice(0, 3)
            }
        })
    }
}

const lamp = (mesh, { color = '[1, 0.5, 0.25]', strength = 2 } = {}) => `mesh(${mesh}).material(solid(color: ${color}).emit(strength: ${strength}))`

test('a box lights as its own faces under any transform', () => {
    const { list } = emitters(`group(${lamp('"box", id: "lamp", size: [2, 4, 6], pos: [1, 2, 3], rot: [0, 90, 0]')}, pos: [0, 10, 0], scale: [2, 1, 1])`, { origin: [0, 1, 0] })
    assert.equal(list.length, 1)
    const [{ kind, center, axes, radiance, copy }] = list
    assert.deepEqual([kind, copy, radiance], ['box', -1, [2, 1, 0.5]])
    ;[2, 11, 3].forEach((v, i) => close(center[i], v, 1e-5, 'centre'))
    // The turn puts the depth of 6 along x, where the group doubles it.
    const sides = [[0, 0, -1], [0, 2, 0], [6, 0, 0]]
    sides.forEach((side, a) => side.forEach((v, i) => close(axes[a][i], v, 1e-5, `axis ${a}`)))
})

test('stand-in boxes keep about the surface area of the mesh', () => {
    const boxArea = axes => 8 * (Math.hypot(...cross(axes[0], axes[1])) + Math.hypot(...cross(axes[1], axes[2])) + Math.hypot(...cross(axes[2], axes[0])))
    const shapes = [
        ['cylinder', '"cylinder", radius: 0.7, height: 3, segments: 128', { radius: 0.7, height: 3, segments: 128 }, [1, 1, 1], 0.002],
        ['cylinder', '"cylinder", radius: 0.7, height: 3, segments: 128', { radius: 0.7, height: 3, segments: 128 }, [2, 0.5, 1], 0.05],
        ['capsule', '"capsule", radius: 0.4, height: 3, segments: 128, rings: 64', { radius: 0.4, height: 3, segments: 128, rings: 64 }, [1, 1, 1], 0.002],
        ['cone', '"cone", radius: 1, height: 2, segments: 128', { radius: 1, height: 2, segments: 128 }, [1, 1, 1], 0.002],
        ['sphere', '"sphere", radius: 1, segments: 128', { radius: 1, segments: 128 }, [3, 1, 1], 0.012],
        ['sphere', '"sphere", radius: 1, segments: 128', { radius: 1, segments: 128 }, [10, 10, 0.1], 0.012]
    ]
    for (const [type, mesh, params, size, tolerance] of shapes) {
        const { positions, indices } = createMeshGeometry(type, params).geo
        const at = i => [0, 1, 2].map(k => positions[i * 3 + k] * size[k])
        let area = 0
        for (let i = 0; i < indices.length; i += 3) {
            const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])]
            area += Math.hypot(...cross(add(b, a, -1), add(c, a, -1))) / 2
        }
        const [{ kind, axes }] = emitters(lamp(`${mesh}, scale: [${size}]`)).list
        assert.equal(kind, 'box')
        close(boxArea(axes) / area, 1, tolerance, `${type} at scale ${size}`)
    }
})

test('a tall narrow cone still lights the scene when scaled back to unit size', () => {
    const [{ axes, radiance }] = emitters(lamp('"cone", radius: 0.000001, height: 100000000000, scale: [1000000, 0.00000000001, 1000000]')).list
    assert.deepEqual(radiance, [2, 1, 0.5])
    // For a cone much taller than its radius, the half width approaches π/4 of the radius.
    for (const i of [0, 2]) close(axes[i][i], Math.PI / 4, 1e-6, 'half width')
    close(axes[1][1], 0.25, 1e-6, 'half height')
})

test('an evenly scaled sphere stays a sphere', () => {
    for (const type of ['sphere', 'icosphere']) {
        const [{ kind, radius, center }] = emitters(lamp(`"${type}", radius: 0.5, pos: [0, 3, 0], rot: [10, 20, 30], scale: [2, 2, 2]`)).list
        assert.equal(kind, 'sphere')
        close(radius, 1, 1e-5, 'radius')
        close(center[1], 3, 1e-6, 'centre')
    }
    assert.equal(emitters(lamp('"sphere", scale: [1, 1, 1.01]')).list[0].kind, 'box')
})

test('a plane and a grid light the side that is drawn', () => {
    // [mesh, the direction that its front faces]
    for (const [mesh, front] of [['"plane", width: 2, height: 4', [0, 1, 0]], ['"grid", width: 2, height: 4', [0, 0, 1]]]) {
        for (const mirror of [1, -1]) {
            const placed = `${mesh}, scale: [${mirror}, 1, 1]`
            const [single] = emitters(lamp(placed)).list
            const [copy] = emitters(`replicate(copies: 1, ${lamp(placed)})`).list
            for (const entry of [single, copy]) {
                const [u, v, face] = entry.axes
                assert.equal(entry.kind, 'panel')
                close(Math.hypot(...cross(u, v)) * 4, 8, 1e-5, 'area')
                close(dot(face, front) / Math.hypot(...face), 1, 1e-6, `${placed} ${entry.copy}`)
            }
        }
    }
})

test('a torus lights as a ring', () => {
    const [{ kind, axes }] = emitters(lamp('"torus", radius: 2, tube: 0.1, scale: [3, 1, 3]')).list
    assert.equal(kind, 'ring')
    ;[[6, 0, 0], [0, 0, 6]].forEach((side, a) => side.forEach((v, i) => close(axes[a][i], v, 1e-5, `radius ${a}`)))
    // The outline of the scaled tube is an ellipse, 0.3 by 0.1.
    close(axes[2][0], 0.2127, 0.003, 'tube')
    close(emitters(lamp('"torus", radius: 2, tube: 0.1, scale: [3, 3, 3]')).list[0].axes[2][0], 0.3, 1e-6, 'tube at an even scale')
    // The shader measures distances by the first of the two radii.
    for (const size of [[0, 1, 1], [1, 1, 0], [1, 1, 3]]) {
        const [{ axes: [u, v, [tube]], radiance }] = emitters(lamp(`"torus", scale: [${size}]`)).list
        assert.ok(Math.hypot(...u) >= Math.hypot(...v) && Math.hypot(...u) > 0 && tube > 0 && radiance[0] === 2, `scale ${size}`)
    }
})

test('a ring is never thicker than the torus that is drawn', () => {
    // A small generator, so that a failure can be repeated.
    let state = 7
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647
    const pick = list => list[Math.floor(random() * list.length)]
    const vec = make => `[${[make(), make(), make()].join(', ')}]`
    const size = () => pick([0, 0, 1, 1, 0.3, 50, 1000])
    const turn = () => pick([0, 0, 90, Math.round(random() * 360)])
    const { positions } = createMeshGeometry('torus', { radius: 1, tube: 0.1, segments: 48, tubeSegments: 12 }).geo
    let lines = 0
    for (let i = 0; i < 400; i++) {
        const mesh = `mesh("torus", radius: 1, tube: 0.1, segments: 48, tubeSegments: 12, rot: ${vec(turn)}, scale: ${vec(size)}).material(solid().emit(strength: 3))`
        const children = `group(scale: ${vec(size)}, rot: ${vec(turn)}, group(scale: ${vec(size)}, rot: ${vec(turn)}, ${mesh}))`
        const { list: [{ axes: [u, v, [tube]], radiance }], tree } = emitters(children)
        if (radiance[0] === 0) continue
        const world = tree.getMeshNodes()[0].getWorldMatrix()
        // The most that a drawn corner lies beside the direction of its ring.
        let thick = 0
        for (let k = 0; k < positions.length; k += 3) {
            const [x, y, z] = positions.slice(k, k + 3)
            const [cos, sin] = [x, z].map(c => c / Math.hypot(x, z))
            const local = [x - cos, y, z - sin]
            const out = [0, 1, 2].map(r => world[r] * local[0] + world[4 + r] * local[1] + world[8 + r] * local[2])
            const along = add(v.map(c => c * cos), u, -sin)
            const length = Math.hypot(...along)
            thick = Math.max(thick, length > 0 ? Math.hypot(...cross(out, along)) / length : Math.hypot(...out))
        }
        assert.ok(tube <= thick * 1.01, `${children}: ${tube} is more than ${thick}`)
        if (thick < 1e-4 * Math.hypot(...u, ...v)) lines++
    }
    assert.ok(lines > 10, `${lines} tori were pressed to a line`)
    // A thin ring keeps its light, however large it is.
    const [giant] = emitters(lamp('"torus", radius: 128, tube: 0.001, segments: 512')).list
    assert.equal(giant.radiance[0], 2)
    close(giant.axes[2][0], 0.001, 1e-5, 'the tube of a giant ring')
    // The corners of this one lie on one circle, so it has no surface to light with.
    const flat = (radius, tube) => emitters(lamp(`"torus", radius: ${radius}, tube: ${tube}, scale: [1, 0, 1]`)).list[0].radiance[0]
    assert.deepEqual([flat(84, 0.000001), flat(84, 0.001)], [0, 2])
    // Only the inner edge of this one lies apart from its ring.
    assert.equal(flat(32768, 0.001), 2)
})

test('a stretched torus keeps about its surface area', () => {
    for (const size of [[2, 1, 1], [3, 1, 1], [1, 1, 0.4], [1, 3, 1], [1, 0.1, 1], [1, 0, 1]]) {
        const { positions, indices } = createMeshGeometry('torus', { radius: 1, tube: 0.1, segments: 256, tubeSegments: 48 }).geo
        const at = i => [0, 1, 2].map(k => positions[i * 3 + k] * size[k])
        let area = 0
        for (let i = 0; i < indices.length; i += 3) {
            const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])]
            area += Math.hypot(...cross(add(b, a, -1), add(c, a, -1))) / 2
        }
        const [{ axes: [u, v, [tube]], radiance }] = emitters(lamp(`"torus", radius: 1, tube: 0.1, scale: [${size}]`)).list
        let around = 0
        const ring = t => add(u.map(x => x * Math.cos(t)), v, Math.sin(t))
        for (let i = 0; i < 720; i++) around += Math.hypot(...add(ring((i + 1) * Math.PI / 360), ring(i * Math.PI / 360), -1))
        close(2 * Math.PI * tube * around / area, 1, 0.05, `scale ${size}`)
        assert.equal(radiance[0], 2)
    }
})

test('the flags of copies follow the copies that light in each frame', () => {
    const scene = n => `iterate(i: 3, ${lamp('"box"', { strength: `max(${n} - i.index, 0)` })}), iterate(j: 2, ${lamp('"sphere"')})`
    const { set, tree } = emitters(scene(2))
    const [boxes, spheres] = tree.getMeshNodes()
    const flags = () => [boxes, spheres].map(node => Array.from(set.copies(node) ?? []))
    assert.deepEqual(flags(), [[1, 1, 0], [1, 1]])
    const arrays = [set.copies(boxes), set.copies(spheres)]
    boxes.instances[0].emission = 0
    boxes.instances[2].emission = 5
    set.collect([boxes, spheres], tree.materials, [0, 0, 0])
    assert.deepEqual(flags(), [[0, 1, 1], [1, 1]])
    assert.deepEqual([set.copies(boxes), set.copies(spheres)].map((array, i) => array === arrays[i]), [true, true], 'a frame allocates none')
    set.collect([spheres], tree.materials, [0, 0, 0])
    assert.deepEqual(flags(), [[], [1, 1]])
})

test('area light vectors use the validated samples from any realm', () => {
    const { tree, set } = emitters(lamp('"box"'))
    const [node] = tree.getMeshNodes()
    const read = baseColor => {
        set.collect([node], { [node.materialId]: { emission: 2, baseColor } }, [0, 0, 0])
        return [...set.data.subarray(MAX_EMITTERS * 4, MAX_EMITTERS * 4 + 3)]
    }
    let reads = 0
    const color = [0.25, 0.5, 1]
    Object.defineProperty(color, 0, { get() { return ++reads === 1 ? 0.25 : NaN } })
    assert.deepEqual(read(color), [0.5, 1, 2])
    assert.equal(reads, 1)
    for (const type of ['Float32Array', 'Float64Array']) {
        assert.deepEqual(read(runInNewContext(`new ${type}([0.25, 0.5, 1])`)), [0.5, 1, 2])
    }
    assert.deepEqual(read(new Uint8Array([0, 1, 0])), [2, 2, 2])
})

test('area lights ignore inherited node slots and box dimensions', () => {
    const { tree, set } = emitters(lamp('"box"'))
    const [node] = tree.getMeshNodes()
    const sparse = Object.setPrototypeOf(new Array(1), Object.create(Array.prototype, { 0: { value: node } }))
    assert.equal(set.collect(sparse, tree.materials, [0, 0, 0]).count, 0)
    node.meshParams = Object.create({ size: [8, 8, 8] })
    set.collect([node], tree.materials, [0, 0, 0])
    assert.equal(set.data[2 * MAX_EMITTERS * 4], 0.5)
})

test('unrepresentable area light radiance stays dark without moving another slot', () => {
    const { tree, set } = emitters(lamp('"box"'))
    const [node] = tree.getMeshNodes()
    const material = { emission: 2, baseColor: [2e38, 1, 1] }
    set.collect([node], { [node.materialId]: material }, [0, 0, 0])
    assert.equal(set.count, 1)
    assert.deepEqual([...set.data.subarray(MAX_EMITTERS * 4, MAX_EMITTERS * 4 + 3)], [0, 0, 0])
})

test('GI guide uses one projection sample for camera and uniforms', () => {
    let reads = 0
    const camera = {
        get projection() { return ++reads === 1 ? 'orthographic' : 'perspective' },
        orthoHeight: 4, near: 0.1, far: 50,
        _position: [0, 0, 0], target: [0, 0, -1], up: [0, 1, 0],
        getViewMatrix: () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
    }
    const gi = new GiRenderer({}, 'glsl')
    gi.prepare({ intensity: 1, radius: 1 }, [], {}, camera, 64, 64)
    assert.equal(gi.camera.projection, 'orthographic')
    assert.equal(gi._forward[3], 1)
    assert.equal(reads, 1)
})

test('area lights use authored material fields and copy overrides only', () => {
    const { tree, set } = emitters(lamp('"box"'))
    const [node] = tree.getMeshNodes()
    const material = Object.assign(Object.create({
        baseColor: [1, 0, 0], albedoSurface: 'o4', uvScale: [4, 4], uvOffset: [1, 1]
    }), { emission: 2 })
    const collect = () => set.collect([node], { [node.materialId]: material }, [0, 0, 0])
    const radiance = () => [...set.data.subarray(MAX_EMITTERS * 4, MAX_EMITTERS * 4 + 3)]
    collect()
    assert.equal(set.textureCount, 0)
    assert.deepEqual(radiance(), [2, 2, 2])

    const sparse = Object.setPrototypeOf([0, 0, 1], Object.assign(Object.create(Array.prototype), { 1: 0.5 }))
    delete sparse[1]
    node.instances = [{ albedoSurface: 'o2', baseColor: sparse }, { emission: 0 }]
    collect()
    assert.deepEqual([...set.copies(node)], [1, 0])
    assert.deepEqual(radiance(), [2, 2, 2])
    const [{ surface, uvScale, uvOffset }] = set.textures
    assert.deepEqual([surface, ...uvScale, ...uvOffset], ['o2', 1, 1, 0, 0])

    node.instances[0].baseColor = new Float32Array([0, 0.5, 1])
    collect()
    assert.deepEqual(radiance(), [0, 1, 2])
})

test('GI emitters ignore inherited or nonfinite material strength and keep animated slots dark', () => {
    const { tree, set } = emitters(lamp('"box"'))
    const [node] = tree.getMeshNodes()
    const collect = material => set.collect([node], { [node.materialId]: material }, [0, 0, 0])
    assert.equal(collect({ emission: Infinity }).count, 0)
    assert.equal(collect(Object.create({ emission: 1, emissionVaries: true })).count, 0)
    const animated = { emission: Infinity, emissionVaries: true, baseColor: [1, 0.5, 0] }
    const radiance = () => Array.from(set.data.subarray(MAX_EMITTERS * 4, MAX_EMITTERS * 4 + 3))
    assert.equal(collect(animated).count, 1)
    assert.deepEqual(radiance(), [0, 0, 0])
    animated.emission = 2
    collect(animated)
    assert.deepEqual(radiance(), [2, 1, 0])
})

test('a dark mesh is not an area light, and a flat box is', () => {
    assert.equal(emitters(lamp('"box"', { strength: 0 })).list.length, 0)
    assert.equal(emitters(BOX).list.length, 0)
    const [{ axes }] = emitters(lamp('"box", size: [2, 2, 0]')).list
    assert.ok(Math.hypot(...axes[2]) > 0 && Math.hypot(...axes[2]) < 0.001)
})

test('a thin bar sends the light of its own surface, and a mesh without a surface none', () => {
    const boxArea = axes => 8 * (Math.hypot(...cross(axes[0], axes[1])) + Math.hypot(...cross(axes[1], axes[2])) + Math.hypot(...cross(axes[2], axes[0])))
    for (const size of [[1, 0.00005, 0.00005], [0.00003, 2, 0.00001], [0.00005, 0, 3], [1, 0.01, 0.00001], [1, 1, 0]]) {
        const [{ axes, radiance }] = emitters(lamp(`"box", size: [${size}], rot: [10, 20, 30]`)).list
        const area = 2 * (size[0] * size[1] + size[1] * size[2] + size[2] * size[0])
        close(boxArea(axes) * radiance[0] / (2 * area), 1, 1e-4, `size ${size}`)
        const least = Math.max(...size) * 1e-4
        for (const [i, axis] of axes.entries()) {
            const side = Math.max(size[i], least)
            close(2 * Math.hypot(...axis), side, side * 1e-6, `size ${size}, side ${i}`)
        }
        for (const [a, b] of [[0, 1], [1, 2], [2, 0]]) close(dot(axes[a], axes[b]), 0, 1e-6, `size ${size}, corners`)
    }
    // A parent that turns and presses its children to a line leaves rounding errors.
    const pressed = (type, turn) => `group(scale: [1, 0, 0], rot: [0, ${turn}, 0], mesh("${type}", rot: [0, ${turn}, 0]).material(solid().emit(strength: 3)))`
    for (const type of ['torus', 'plane', 'grid', 'box', 'sphere', 'cone']) {
        for (const turn of [0, 10, 30, 45, 77]) {
            const [{ kind, radiance, axes }] = emitters(pressed(type, turn)).list
            if (kind !== 'ring' && radiance[0] > 0) close(boxArea(axes), 0, 1e-3, `${type} turned by ${turn}`)
        }
    }
    const empty = ['"box", size: [2, 0, 0]', '"box", size: [0, 0, 0]', '"box", scale: [0, 0, 1]', '"sphere", scale: [0, 0, 0]', '"plane", scale: [0, 1, 1]', '"torus", scale: [0, 0, 0]', '"torus", scale: [1, 0, 0]', '"torus", scale: [0, 1, 0]', '"cone", scale: [1, 0, 0]']
    for (const mesh of empty) {
        const { list } = emitters(`${lamp(mesh)}, ${lamp('"box", id: "next"')}`)
        assert.deepEqual([list.length, list[0].radiance, list[1].id], [2, [0, 0, 0], 'next'], mesh)
    }
})

test('a copy lights with the material and the side that it is drawn with', () => {
    const tree = SceneTree.fromIR(ir(`replicate(copies: 4, ${lamp('"plane", width: 2, height: 2')})`))
    tree.expandReplicatedInstances(0)
    const [node] = tree.getMeshNodes()
    Object.assign(node.instances[0], { baseColor: new Float32Array([1, 0, 0]), emission: 3, albedoSurface: 'o2', uvScale: new Float64Array([2, 3]), uvOffset: new Float32Array([0.5, 0.25]) })
    node.instances[1].cullMode = 'front'
    node.instances[2].cullMode = 'none'
    const set = new EmitterSet().collect([node], tree.materials, [0, 0, 0])
    const row = (slot, r) => Array.from(set.data.subarray((r * MAX_EMITTERS + slot) * 4, (r * MAX_EMITTERS + slot) * 4 + 4))
    assert.deepEqual(row(0, 1).slice(0, 3), [3, 0, 0])
    const [{ surface, uvScale, uvOffset }] = set.textures
    assert.deepEqual([set.textureCount, surface, [...uvScale], [...uvOffset]], [1, 'o2', [2, 3], [0.5, 0.25]])
    assert.deepEqual([0, 1, 3].map(k => Math.sign(row(k, 4)[1])), [1, -1, 1], 'the lit side')
    assert.deepEqual([0, 1, 2, 3].map(k => row(k, 0)[3]), [6, 2, 1, 2], 'a panel with a texture, a panel, both sides, a panel')
})

test('cone copies keep their own centres when the lighting origin moves', () => {
    const cone = 'mesh("cone", height: 4, pos: [1, 2, 3]).material(surface(o1, uvScale: [2, 3], uvOffset: [0.25, 0.5]).emit(strength: 2))'
    const { tree, set, list } = emitters(`replicate(copies: 2, translation: [3, 4, 5], ${cone})`, { origin: [11, 12, 13] })
    const [node] = tree.getMeshNodes()
    // The box of a cone sits a quarter of its height below the centre.
    assert.deepEqual(list.map(light => light.center), [[-10, -11, -10], [-7, -7, -5]])
    assert.deepEqual(list.map(light => light.axes[1]), [[0, 1, 0], [0, 1, 0]])
    const original = set.data.slice()
    const expected = original.slice()
    expected.set([0, -1, 0], 0)
    expected.set([3, 3, 5], 4)
    assert.deepEqual(set.relativeTo([1, 2, 3], new Float32Array(original.length)), expected)
    assert.deepEqual(set.data, original)

    node.instances[0].emission = 0
    set.collect([node], tree.materials, [0, 0, 0])
    assert.deepEqual([...set.copies(node)], [0, 1])
    assert.deepEqual([...set.data.slice(0, 3)], [4, 5, 8])
    assert.equal(set.owners[1].node, null)
    set.collect([node], {}, [0, 0, 0])
    assert.deepEqual([set.count, set.textureCount, set.copies(node), set.owners[0].node], [0, 0, undefined, null])
    const { surface, uvScale, uvOffset } = set.textures[0]
    assert.deepEqual([surface, ...uvScale, ...uvOffset], [null, 1, 1, 0, 0])
})

test('lamp means keep previous and current reads separate after a scene is reopened', () => {
    const prior = 'mesh("box").material(surface(previous(o1)).emit(strength: 2))'
    const live = 'mesh("sphere").material(surface(o1).emit(strength: 2))'
    const source = program([prior, live].join(', '), 'scene(mesh("box")).write(o1)\n')
    const tree = SceneTree.fromIR(compileScenes(compile(unparse(compile(source))))[1].ir)
    const set = new EmitterSet()
    const [box, sphere] = tree.getMeshNodes()
    const means = nodes => {
        set.collect(nodes, tree.materials, [0, 0, 0])
        return set.textures.slice(0, set.textureCount).map(entry => entry.surface)
    }
    assert.deepEqual(means([box, sphere]), ['scene_prev_o1', 'o1'])
    assert.deepEqual(means([sphere, box]), ['o1', 'scene_prev_o1'])
})

test('lamps with the same part of the same texture share its mean', () => {
    const paper = (surface, uv = '') => `mesh("sphere", id: "${surface}${uv.length}").material(surface(${surface}${uv}).emit(strength: 2))`
    const { set } = emitters(`${paper('o1')}, ${lamp('"box", id: "plain"')}, ${paper('o2')}, iterate(i: 3, ${paper('o1')}), ${paper('o1', ', uvScale: [2, 1]')}, ${paper('o1', ', uvOffset: [0, 0.5]')}, ${paper('o1', ', uvScale: [1, 1]')}`)
    const kinds = Array.from({ length: set.count }, (_, i) => set.data[i * 4 + 3])
    assert.deepEqual(set.textures.slice(0, set.textureCount).map(({ surface, uvScale, uvOffset }) => [surface, ...uvScale, ...uvOffset]), [['o1', 1, 1, 0, 0], ['o2', 1, 1, 0, 0], ['o1', 2, 1, 0, 0], ['o1', 1, 1, 0, 0.5]])
    // A sphere is of kind 0 and a box of kind 1. Each column before the mean of a lamp adds 4, and its own column 4 more.
    assert.deepEqual(kinds, [4, 1, 8, 4, 4, 4, 12, 16, 4])
})

test('emitters take their places in scene order and copies in index order', () => {
    const row = n => `replicate(copies: ${n}, translation: [1, 0, 0], ${lamp('"box", id: "copy"')})`
    const ids = children => emitters(children).list.map(({ id, copy }) => (copy < 0 ? id : `${id}${copy}`))
    assert.deepEqual(ids(`${lamp('"box", id: "a"')}, ${row(3)}, ${BOX}, ${lamp('"sphere", id: "b"')}`), ['a', 'copy0', 'copy1', 'copy2', 'b'])
    const below = emitters(`${lamp('"box", id: "a"')}, ${row(MAX_EMITTERS - 2)}`)
    assert.deepEqual([below.set.count, below.set.overflow], [MAX_EMITTERS - 1, false])
    const full = emitters(`${lamp('"box", id: "a"')}, ${row(MAX_EMITTERS - 1)}`)
    assert.deepEqual([full.set.count, full.set.overflow], [MAX_EMITTERS, false])
    const over = emitters(`${row(MAX_EMITTERS - 1)}, ${lamp('"box", id: "a"')}, ${lamp('"sphere", id: "b"')}`)
    assert.deepEqual([over.set.count, over.set.overflow, over.list.at(-1).id], [MAX_EMITTERS, true, 'a'])
    const [copies, a, b] = over.tree.getMeshNodes()
    assert.deepEqual([Array.from(over.set.copies(copies)).filter(Boolean).length, over.set.has(a), over.set.has(b)], [MAX_EMITTERS - 1, true, false])
    over.set.collect([b], over.tree.materials, [0, 0, 0])
    assert.deepEqual([over.set.count, over.set.overflow, over.set.has(a), over.set.has(b)], [1, false, false, true])
})

test('an animated strength keeps its place while it is 0', () => {
    const strength = 'osc(type: oscKind.saw)'
    const scene = `${lamp('"box", id: "a"', { strength })}, ${lamp('"box", id: "b"')}`
    for (const phase of [0, 0.5]) assert.deepEqual(emitters(scene, { phase }).list.map(({ id }) => id), ['a', 'b'])
    assert.deepEqual(emitters(scene).list[0].radiance, [0, 0, 0])
    close(emitters(scene, { phase: 0.5 }).list[0].radiance[0], 8, 0.05, 'strength at half of the range')
    // The strength of a copy can depend on its index. Copies that are never lit take no place.
    const some = emitters(`iterate(i: 4, ${lamp('"box", id: "c"', { strength: 'i.index * 2' })})`).list
    assert.deepEqual(some.map(({ copy, radiance }) => [copy, radiance[0]]), [[1, 2], [2, 4], [3, 6]])
})

test('the guide counts in the instanced vertex budget', () => {
    // 65,535 copies of 2,304 vertices are 151 million vertices. The limit is 268 million.
    const copies = 'iterate(i: 255, iterate(j: 257, mesh("sphere", segments: 28, pos: [i.index, j.index, 0]).material(solid(color: [1, 1, 1]))))'
    const vertices = createMeshGeometry('sphere', { segments: 28 }).vertexCount
    assert.ok(vertices * 65535 < 268435456 && vertices * 65535 * 2 > 268435456, `${vertices} vertices`)
    ir(copies)
    ir(`gi(intensity: 0), ${copies}`)
    assert.match(refusal(`gi(), ${copies}`).message, /budget/)
    assert.match(refusal(`gi(intensity: osc()), ${copies}`).message, /budget/)
})

test('the compiler counts the meshes that take a place', () => {
    const scenes = [
        `iterate(i: 9, ${lamp('"box", size: [0, 0, 1]')}), ${lamp('"sphere"')}`,
        `iterate(i: 9, ${lamp('"box"', { strength: 'i.index' })})`,
        `iterate(i: 9, ${lamp('"box"', { strength: 'i.index * time' })})`,
        `iterate(i: 9, ${lamp('"box"', { strength: 'max(i.index - 4, 0)' })})`,
        `iterate(i: 3, iterate(j: 4, ${lamp('"plane"', { strength: 'i.index * j.index' })}))`,
        `replicate(copies: 5, ${lamp('"torus"')}), ${lamp('"cone"', { strength: 'osc(type: oscKind.saw)' })}, ${BOX}`,
        `group(${lamp('"sphere", scale: [0, 0, 0]')}, ${lamp('"box"')}, scale: [1, 0, 1]), ${lamp('"capsule"')}`
    ]
    const counts = scenes.map(children => countGlowing(ir(children), isAreaLight))
    assert.deepEqual(counts, [10, 8, 9, 4, 6, 6, 3])
    for (const phase of [0, 0.3]) assert.deepEqual(scenes.map(children => emitters(children, { phase }).set.count), counts, `at ${phase}`)
})

test('the compiler warns of a scene with more glowing meshes than area lights', () => {
    const warnings = children => {
        const seen = []
        const { warn } = console
        console.warn = text => seen.push(text)
        try {
            compileGraph(program(children))
        } finally {
            console.warn = warn
        }
        return seen
    }
    const row = (n, mesh = '"box"') => `iterate(i: ${n}, ${lamp(mesh)})`
    assert.deepEqual(warnings(`gi(), ${row(MAX_EMITTERS)}`), [])
    assert.deepEqual(warnings(row(MAX_EMITTERS + 1)), [])
    const [text, ...others] = warnings(`gi(), group(replicate(copies: 9, translation: [1, 0, 0], ${row(8)})), ${BOX}`)
    assert.deepEqual(others, [])
    assert.match(text, /S017: gi\(\) at line 3 col 3 has 64 area lights, but 72 meshes can glow\. The last 8 /)
})

test('the guide rejects invalid frame dimensions before writing output', () => {
    const out = [12, 13]
    for (const side of [0, -1, Infinity, NaN]) {
        assert.throws(() => guideSize(side, 1080, out), RangeError)
        assert.throws(() => guideSize(1920, side, out), RangeError)
        assert.deepEqual(out, [12, 13])
    }
})

test('the guide keeps up to 360 pixels of the short side, with a margin, and stays bounded', () => {
    const sizes = [[1920, 1080, 800, 450], [1080, 1920, 450, 800], [3840, 2160, 800, 450], [300, 200, 375, 250], [8000, 500, 2048, 128], [1, 1, 1, 1]]
    for (const [width, height, ...expected] of sizes) assert.deepEqual(guideSize(width, height), expected, `${width}x${height}`)
})

test('the gather of a cube face takes more steps than the shared kernel', () => {
    for (const lang of ['glsl', 'wgsl']) {
        const steps = shader => /NM_GI_STEPS(?:: i32)? = (\d+);/.exec(shader)[1]
        assert.deepEqual([steps(giGatherShader(lang)), steps(giCubeGatherShader(lang))], ['6', '24'])
    }
})

test('a refused GI texture leaves no partial allocation and the same guide can retry', () => {
    for (const failed of ['scene_gi_cube_light', 'scene_gi_cube_normal', 'scene_gi_emitter_means']) {
        for (const registered of [false, true]) {
            const textures = new Map()
            let refuse = true
            const failure = new Error('GI allocation refused')
            const backend = {
                textures,
                createTexture(id, spec) {
                    if (refuse && id === failed && !registered) throw failure
                    assert.ok(!textures.has(id), id)
                    textures.set(id, spec)
                    if (refuse && id === failed) throw failure
                },
                destroyTexture(id) { textures.delete(id) },
                uploadDataTexture() {}
            }
            const gi = new GiRenderer(backend, 'wgsl')
            const camera = new CameraNode({ position: [1, 2, 3], target: [0, 0, 0], fov: 70 })
            gi.prepare({ intensity: 1, radius: 1 }, [], {}, camera, 64, 64, true)
            assert.throws(() => gi.allocate(), error => error === failure)
            assert.ok(!textures.has(failed), failed)
            if (failed !== 'scene_gi_emitter_means') {
                assert.ok(!textures.has('scene_gi_cube_light') && !textures.has('scene_gi_cube_normal'))
            }
            refuse = false
            gi.allocate()
            assert.equal(textures.get('scene_gi_cube_light').width, gi.width * 6)
            assert.equal(textures.get('scene_gi_cube_normal').width, gi.width * 6)
            assert.ok(textures.has('scene_gi_emitter_means'))
            gi.release(() => {})
            assert.equal(textures.size, 0)
        }
    }
})

test('the guide holds the whole frame and its margin, for any size and tile', () => {
    const size = [[1920, 1080], [4096, 3], [3, 4096], [8000, 500], [333, 777], [640, 361], [1, 1]]
    for (const projection of ['perspective', 'orthographic']) {
        for (const [width, height] of size) {
            const camera = new CameraNode({ position: [1, 2, 3], target: [0, 0, 0], fov: 70 })
            camera.projection = projection
            camera.orthoHeight = 3
            const gi = new GiRenderer({}, 'glsl')
            const frame = () => {
                gi.prepare({ intensity: 1, radius: 1 }, [], {}, camera, camera.tile?.width ?? width, camera.tile?.height ?? height)
                return [...gi._frame]
            }
            const [scaleX, scaleY, left, bottom] = frame()
            for (const [low, extent] of [[left, scaleX], [bottom, scaleY]]) {
                assert.ok(low > 0.0999 && low + extent < 0.9001, `${projection} ${width}x${height}: from ${low} over ${extent}`)
            }
            // The guide's pixels are square, and its camera draws what the frame's mapping says.
            const [w, h] = guideSize(width, height)
            const matrix = gi.camera.getProjectionMatrix(w / h)
            const own = camera.getProjectionMatrix(width / height)
            close(matrix[0] / own[0], scaleX, 1e-5, 'width of the frame in the guide')
            close(matrix[5] / own[5], scaleY, 1e-5, 'height of the frame in the guide')
            close(Math.hypot(...gi._right.slice(0, 3)) / w, Math.hypot(...gi._up.slice(0, 3)) / h, 1e-6, 'pixel size')
            // A tile reads its own part of the same guide.
            camera.tile = { x: 0, y: 0, width: width / 2, height, fullWidth: width, fullHeight: height }
            const tile = frame()
            assert.deepEqual([tile[0] * 2, ...tile.slice(1)].map(v => v.toFixed(9)), [scaleX, scaleY, left, bottom].map(v => v.toFixed(9)))
        }
    }
})
