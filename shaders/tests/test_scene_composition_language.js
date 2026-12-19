/**
 * W26 Phase 1 language, validation, stability, and canonical unparse tests.
 *
 * Enumerates scene-composition fixtures under
 * `shaders/tests/fixtures/scene-composition/` and verifies compilation,
 * canonical defaults, diagnostics, stability registration, and idempotent
 * unparse round-trips.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'

import { compile } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { compileProgramCamera, compileProgramCameraCall, compileScene, isAnimationDescriptor, SCENE_CALL_KINDS } from '../src/rendering/scene-compiler.js'
import { CAMERA_FIELDS, ProgramCamera } from '../src/scene/camera-contract.js'
import { SceneTree } from '../src/scene/tree.js'
import { REPLICATE_CURVES, createReplicationPlan } from '../src/scene/replicate.js'
import { createMeshGeometry } from '../src/geometry/primitives.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { FEATURES, SURFACE } from '../src/stability.js'
import { groupGlobalsByCategory } from '../src/runtime/effect.js'
import { readEffectDefinition } from '../../scripts/lib/portable-catalog.mjs'

import { registerStudyOps } from './helpers/scene-studies.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
registerStudyOps(registerOp, registerStarterOps, id =>
    readEffectDefinition(path.join(REPO_ROOT, 'shaders/effects', id)).definition)
const FIXTURES_DIR = path.join(__dirname, 'fixtures', 'scene-composition')

function compileSceneDsl(source) {
    const compiled = compile(source)
    assert.deepEqual(compiled.diagnostics, [], `expected clean compile, got: ${JSON.stringify(compiled.diagnostics)}`)
    const ir = compileScene(compiled)
    return { compiled, ir }
}

function expectSceneError(source, pattern, label) {
    const compiled = compile(source)
    if (compiled.diagnostics.length > 0) {
        const msg = compiled.diagnostics.map(d => d.message).join(' | ')
        assert.match(msg, pattern, `${label}: unexpected validator diagnostic`)
        return
    }
    assert.throws(
        () => compileScene(compiled),
        pattern,
        `${label}: expected compileScene error matching ${pattern}`
    )
}


function hierarchyRoundTrip(source) {
    const program = compile(source)
    const scene = compileScene(program)
    const text = unparse(program)
    const reopened = compile(text)
    assert.equal(unparse(reopened), text)
    assert.deepEqual(compileScene(reopened), scene)
    assert.deepEqual(compileProgramCamera(reopened), compileProgramCamera(program))
    return { scene, text, camera: compileProgramCamera(program) }
}

test('the printed row includes both ends and the ring closes without duplicating a center', () => {
    const source = fs.readFileSync(path.join(FIXTURES_DIR, 'iterate-print.dsl'), 'utf8')
    const { scene, text } = hierarchyRoundTrip(source)
    assert.match(text, /iterate\(\s*row: 5,/)
    assert.match(text, /iterate\(\s*ring: 9,/)
    assert.ok(text.includes('// Keep both ends of the open row.'))
    const tree = SceneTree.fromIR(scene)
    tree.expandReplicatedInstances()
    const row = tree.getById('line-print').instances
    const ring = tree.getById('ring-print').instances
    assert.equal(row.length, 5)
    assert.equal(ring.length, 9)
    for (const [i, copy] of row.entries()) {
        assert.equal(copy.worldMatrix[12], -1.5 + 0.75 * i)
        assert.deepEqual(copy.indexPath, [i])
    }
    for (const [i, copy] of ring.entries()) {
        const angle = 2 * Math.PI * i / ring.length
        const m = copy.worldMatrix
        assert.deepEqual(copy.indexPath, [i])
        assert.ok(Math.abs(m[12] - Math.cos(angle)) < 1e-6)
        assert.ok(Math.abs(m[13] - 0.45 - Math.sin(angle)) < 1e-6)
        const next = ring[(i + 1) % ring.length].worldMatrix
        const gap = Math.hypot(m[12] - next[12], m[13] - next[13])
        assert.ok(Math.abs(gap - 2 * Math.sin(Math.PI / ring.length)) < 1e-6)
    }
})

test('camera relief preserves the light rig, striped foreground, density and fog across edits', () => {
    const source = fs.readFileSync(path.join(FIXTURES_DIR, 'camera-relief.dsl'), 'utf8')
    const { scene, text } = hierarchyRoundTrip(source)
    assert.match(text, /\/\/ The foreground covers part of the relief\./)
    assert.equal(scene.nodes.find(node => node.id === 'relief').mode, 'smooth')
    const tree = SceneTree.fromIR(scene)
    const bindings = collectBindings(tree)
    evaluateBindings(bindings, 0)
    const density = tree.fog.density
    evaluateBindings(bindings, 0.25)
    assert.notEqual(tree.fog.density, density)
    assert.ok(tree.getById('stripes'))
    assert.ok(tree.lights[0].group)
})

test('camera relief checks winner masks before applying the ceiling for each visible surface', async () => {
    const { compareRelief, reliefMask } = await import('./helpers/scene-studies.mjs')
    const depth = Uint8Array.of(0, 0, 0, 255, 120, 120, 120, 255, 140, 140, 140, 255)
    const materials = Uint8Array.of(0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 128)
    assert.deepEqual([...reliefMask(depth, materials)], [0, 1, 2])
    const ref = { mask: [0, 1, 2], data: Array(12).fill(0) }
    const image = (bg, mesh, volume) => ({
        mask: [...ref.mask], data: [bg, 0, 0, 0, 0, mesh, 0, 0, 0, 0, volume, 0]
    })
    assert.equal(compareRelief(ref, image(6, 6, 8), 'smooth').maxDelta, 8)
    assert.equal(compareRelief(ref, image(6, 6, 7), 'voxel').maxDelta, 7)
    assert.throws(() => compareRelief(ref, image(6, 7, 0), 'smooth'), /mesh/)
    assert.throws(() => compareRelief(ref, image(7, 0, 0), 'voxel'), /background/)
    assert.throws(() => compareRelief(ref, image(0, 0, 8), 'voxel'), /voxel/)
    assert.throws(() => compareRelief(ref, image(0, 0, 9), 'smooth'), /smooth/)
    for (const mask of [undefined, [], [1, 0, 2], [0, 2, 1]]) {
        assert.throws(() => compareRelief(ref, { ...image(255, 255, 255), mask }, 'smooth'), /mask/)
    }
    for (const mask of [[0, 0, 2], [0, 1, 1], [1, 1, 2]]) {
        const empty = { ...ref, mask }
        assert.throws(() => compareRelief(empty, empty, 'smooth'), /empty/)
    }
})

describe('native scene signal and color syntax', () => {
    const names = ['signals-map', 'signals-expression', 'signals-snoise', 'signals-periodic',
        'signals-errors', 'colors-hsl', 'colors-mix']
    for (const name of names) {
        test(name + ' preserves typed fields and authored expressions', () => {
            const source = fs.readFileSync(path.join(FIXTURES_DIR, name + '.dsl'), 'utf8')
            if (name === 'signals-errors') {
                expectSceneError(source, /map\(\) from range has zero width at line 11 col 21/, name)
                return
            }
            const { text } = hierarchyRoundTrip(source)
            assert.match(text, /\btime\b/)
            if (name === 'signals-periodic') {
                assert.ok(text.includes('// A closed ring has no repeated last spoke.'))
                assert.match(text, /id: "spoke"/)
            }
        })
    }

    test('precedence, right grouping and keyword order survive a scene edit', () => {
        const { text } = hierarchyRoundTrip(`search synth
scene(
  // Keep the expression on the scene field.
  background: colorMix(hsl(l: 0.5, h: time, s: 1), #00f, space: "linear", amount: time),
  exposure: map(time, to: [0, 2], from: [0, 1]),
  mesh("box", pos: [-(time + 1), 5 % (2 * time + 3), time / (time / 2 + 1)])
).write(o0)
render(o0)`)
        assert.ok(text.includes('// Keep the expression on the scene field.'))
        assert.ok(text.includes('hsl(h: time, s: 1, l: 0.5)'))
        assert.ok(text.includes('amount: time, space: "linear"'))
        assert.ok(text.includes('map(time, from: [0, 1], to: [0, 2])'))
        assert.ok(text.includes('[-(time + 1), 5 % (2 * time + 3), time / (time / 2 + 1)]'))
    })

    test('a repeated signal keyword cannot silently replace the first expression', () => {
        assert.throws(() => compile('search synth\nscene(exposure: map(time, to: [0, 2], to: [0, 3]), mesh("box")).write(o0)'),
            /Duplicate map\(\) argument 'to'.*line 2 col 39/)
    })

    test('invalid signals fail at the authored location', () => {
        for (const [expr, reason] of [
            ['1 / 0', /non-finite/], ['time % 0', /non-finite/], ['sqrt(-1)', /non-finite/],
            ['map(time, from: [0])', /vec2/], ['map(time, clamp: 0)', /boolean/],
            ['map(time, x: 2)', /Duplicate/], ['map(time, clmp: true)', /Unknown/],
            ['snoise(time, seed: time)', /static uint32/], ['snoise(time, seed: 0.5)', /static uint32/],
            ['snoise(time, seed: -1)', /static uint32/], ['snoise(time, seed: 4294967296)', /static uint32/],
            ['colorMix(#fff, #000, space: "xyz")', /space/], ['colorMix(#fff, [0, 1])', /vec3/],
            ['hsl(h: [0, 1])', /scalar/], ['sin(time, 1)', /positional/]
        ]) {
            const { diagnostics, ...program } = compile(`search synth\nscene(exposure: ${expr}, mesh("box")).write(o0)`)
            assert.deepEqual(diagnostics, [])
            assert.throws(() => compileScene(program), e => {
                assert.match(e.message, reason, expr)
                assert.match(e.message, /at line 2 col [1-9]/, expr)
                return true
            })
        }
        expectSceneError('search synth\nlet time = 0.2\nscene(exposure: time, mesh("box")).write(o0)',
            /cannot be assigned/, 'read-only phase')
        expectSceneError('search synth\nscene(light(type: "point", falloff: time), mesh("box")).write(o0)',
            /falloff/, 'static-only field')
    })
})

describe('scene.geometry2 syntax and canonical defaults', () => {
    for (const [child, type, params] of [
        ['group(mesh("cone"))', 'cone', { radius: 1, height: 2, segments: 32 }],
        ['mesh("capsule")', 'capsule', { radius: 0.5, height: 2, segments: 32, rings: 8 }],
        ['mesh("icosphere")', 'icosphere', { radius: 1, subdivisions: 2 }],
        ['mesh("grid")', 'grid', { width: 1, height: 1, segX: 1, segY: 1 }],
        ['mesh(mesh0)', 'loaded', {}],
    ]) {
        test(child, () => {
            const { scene, text } = hierarchyRoundTrip(`search synth
scene(${child}).write(o0)`)
            const meshes = scene.nodes.filter(n => n.type === 'mesh')
            assert.equal(meshes.length, 1)
            assert.equal(meshes[0].meshType, type)
            assert.deepEqual(meshes[0].meshParams, params)
            if (type === 'loaded') assert.equal(meshes[0].meshRef, 'mesh0')
            if (type === 'cone') assert.equal(meshes[0].parent, 0)
            assert.ok(text.includes(type === 'loaded' ? 'mesh(mesh0)' : `mesh("${type}")`), text)
        })
    }
})

test('geometry parameters admit their endpoints, preserve authored fields and stay closed by shape', () => {
    const source = args => `search synth
scene(mesh(${args})).write(o0)`
    for (const [args, params] of [
        ['"cone", segments: 3, height: 0.01, radius: 0.25', { radius: 0.25, height: 0.01, segments: 3 }],
        ['"cone", segments: 512', { radius: 1, height: 2, segments: 512 }],
        ['"capsule", radius: 1, height: 2, segments: 3, rings: 2', { radius: 1, height: 2, segments: 3, rings: 2 }],
        ['"capsule", rings: 256, segments: 512', { radius: 0.5, height: 2, segments: 512, rings: 256 }],
        ['"icosphere", subdivisions: 0', { radius: 1, subdivisions: 0 }],
        ['"icosphere", subdivisions: 6', { radius: 1, subdivisions: 6 }],
        ['"grid", segX: 512, segY: 1', { width: 1, height: 1, segX: 512, segY: 1 }],
        ['"grid", segX: 1, segY: 512', { width: 1, height: 1, segX: 1, segY: 512 }],
    ]) {
        const { scene, text } = hierarchyRoundTrip(source(args))
        assert.deepEqual(scene.nodes[0].meshParams, params, args)
        for (const field of args.split(', ').slice(1)) assert.ok(text.includes(field), text)
    }
    for (const [shapes, key, invalid] of [
        [['cone', 'capsule', 'icosphere'], 'radius', [0, -1]],
        [['grid', 'cone'], 'height', [0, -1]],
        [['grid'], 'width', [0, -1]],
        [['cone', 'capsule'], 'segments', [2, 513, 3.5]],
        [['capsule'], 'rings', [1, 257, 2.5]],
        [['icosphere'], 'subdivisions', [-1, 7, 1.5]],
        [['grid'], 'segX', [0, 513, 1.5]],
        [['grid'], 'segY', [0, 513, 1.5]],
    ]) {
        for (const shape of shapes) {
            for (const value of [...invalid, '"1"', 'osc()']) {
                const args = `"${shape}", ${key}: ${value}`
                expectSceneError(source(args), new RegExp(key), args)
            }
        }
    }
    for (const fields of ['radius: 1.01', 'height: 0.99', 'height: 2, radius: 2']) {
        expectSceneError(source('"capsule", ' + fields), /height.*radius/, fields)
    }
    for (const args of ['"cone", rings: 3', '"capsule", tube: 2', '"icosphere", segments: 4',
        '"grid", radius: 1', '"plane", segX: 2', 'mesh0, height: 2', 'mesh7, segments: 32']) {
        expectSceneError(source(args), /Unknown keyword/, args)
    }
    for (const bad of ['mesh8', 'mesh00', '"mesh0"']) expectSceneError(source(bad), /mesh/i, bad)
})

test('scene geometry fixtures round-trip primitive and loaded identities, transforms and materials', () => {
    const expected = {
        'geometry-primitives2.dsl': ['cone', 'capsule', 'icosphere'],
        'geometry-grid.dsl': ['grid'],
        'geometry-loaded-obj.dsl': ['mesh0'],
        'geometry-loaded-gltf.dsl': ['mesh7'],
        'geometry-instanced-loaded.dsl': ['mesh0', 'mesh0'],
    }
    const names = fs.readdirSync(FIXTURES_DIR).filter(name => name.startsWith('geometry-') && name.endsWith('.dsl'))
    assert.deepEqual(names.sort(), Object.keys(expected).sort())
    for (const name of names) {
        const source = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
        const { scene, text } = hierarchyRoundTrip(source)
        const meshes = scene.nodes.filter(n => n.type === 'mesh')
        assert.deepEqual(meshes.map(m => m.meshRef ?? m.meshType), expected[name], name)
        for (const m of meshes) {
            assert.ok(scene.materials[m.material], name)
            assert.ok(text.includes(`id: "${m.id}"`), name)
            if (m.meshRef) assert.ok(text.includes(`mesh(${m.meshRef},`), text)
        }
    }
    assert.equal(FEATURES['scene.geometry2'], 'experimental')
    assert.equal(SURFACE.grammar.ExtendedMeshPrimitive, 'scene.geometry2')
    assert.equal(SURFACE.grammar.LoadedMeshRef, 'scene.geometry2')
})

test('scene orthographic camera retains height, explicit fov and projection', () => {
    const { scene, camera, text } = hierarchyRoundTrip(`search synth
scene(camera(projection: "orthographic", height: 4, fov: 60), mesh("sphere")).write(o0)`)
    assert.equal(scene.camera.projection, 'orthographic')
    assert.equal(camera.source, 'scene')
    assert.equal(camera.fields.height, 4)
    assert.ok(!('projection' in camera.fields))
    assert.match(text, /projection: "orthographic"/)
    assert.match(text, /fov: 60/)
})

test('a grouped camera is the one effective camera and supplies local host fields', () => {
    const { scene, camera } = hierarchyRoundTrip(`search synth
scene(group(pos: [2, 0, 0], camera(pos: [0, 0, 5])), mesh("sphere")).write(o0)`)
    assert.equal(camera.source, 'scene')
    assert.deepEqual(camera.fields.pos, [0, 0, 5])
    assert.deepEqual(scene.camera.position, camera.fields.pos)
})

test('projection is scene-local and the host reads a single local camera', () => {
    assert.equal(Object.hasOwn(CAMERA_FIELDS, 'projection'), false)
    assert.throws(() => new ProgramCamera().set({ projection: 'orthographic' }), /projection/)
    const statement = compile('search synth\ncamera(projection: "orthographic")\nnoise().write(o0)')
    assert.throws(() => compileProgramCameraCall(statement.cameraStatement.call), /projection/)
    const implicit = compileSceneDsl('search synth\nscene(mesh("sphere")).write(o0)')
    assert.equal(compileProgramCamera(implicit.compiled).source, 'default')
    assert.equal(SceneTree.fromIR(implicit.ir).projection, 'perspective')
    for (const source of [
        'scene(camera(), group(camera()))',
        'scene(group(group(camera())), group(camera()))',
        'camera()\nscene(group(camera()))'
    ]) {
        expectSceneError('search synth\n' + source + '.write(o0)', /second declaration|one camera/, source)
    }
    for (const arg of ['1', '"panoramic"', 'osc()']) {
        expectSceneError(`search synth\nscene(camera(projection: ${arg})).write(o0)`, /projection/, arg)
    }
    for (const child of ['camera()', 'light()']) {
        for (const loop of ['replicate', 'iterate']) {
            expectSceneError(`search synth\nscene(${loop}(group(${child}))).write(o0)`, /replicate|iterate|iterator/, loop)
        }
        expectSceneError(`search synth\nscene(group(${child}.emit())).write(o0)`, /no links/, child)
    }
})

test('hierarchy fixtures retain authored fields, comments and parent references', () => {
    const fixture = name => fs.readFileSync(path.join(FIXTURES_DIR, name + '.dsl'), 'utf8')
    assert.equal(FEATURES['scene.hierarchy2'], 'experimental')
    assert.equal(SURFACE.grammar.SceneProjection, 'scene.hierarchy2')
    assert.equal(SURFACE.grammar.GroupView, 'scene.hierarchy2')
    const ortho = hierarchyRoundTrip(fixture('camera-ortho'))
    assert.equal(ortho.scene.camera.projection, 'orthographic')
    assert.equal(ortho.scene.fog.distance, 'plane')
    const rig = hierarchyRoundTrip(fixture('camera-parented'))
    assert.equal(rig.scene.camera.parent, 1)
    assert.equal(rig.scene.nodes[0].id, 0)
    assert.match(rig.text, /The parent moves/)
    const lit = hierarchyRoundTrip(fixture('light-parented'))
    assert.deepEqual(lit.scene.lights.map(light => light.parent), [0, 0])
    expectSceneError(fixture('hierarchy-invalid'), /second declaration|one camera/, 'nested cameras')
    for (const child of ['light()', 'camera()']) {
        expectSceneError(`search synth\nscene(group(scale: [1, 0, 1], group(${child}))).write(o0)`,
            /singular/i, 'singular ancestor')
    }
})

describe('W26 P1-4 fog() language contract', () => {
    test('§1.1 probe: bare fog() inside scene() compiles with §3.4 canonical defaults', () => {
        const { ir } = compileSceneDsl('search synth\nscene(fog(), mesh("sphere")).write(o0)\nrender(o0)')
        assert.deepEqual(ir.fog, {
            mode: 'linear',
            distance: 'radial',
            color: [0, 0, 0],
            near: 0,
            far: 100,
            density: 0.01
        })
        const tree = SceneTree.fromIR(ir)
        assert.ok(tree.fog, 'SceneTree.fromIR builds a fog node')
        assert.equal(tree.fog.mode, 'linear')
        assert.equal(tree.fog.distance, 'radial')
        assert.deepEqual(tree.fog.color, [0, 0, 0])
        assert.equal(tree.fog.near, 0)
        assert.equal(tree.fog.far, 100)
        assert.equal(tree.fog.density, 0.01)
    })

    test('linear fog requires far > near', () => {
        expectSceneError(
            'search synth\nscene(fog(mode: "linear", near: 10, far: 10), mesh("sphere")).write(o0)\nrender(o0)',
            /far must be greater than near/i,
            'far equal to near'
        )
        expectSceneError(
            'search synth\nscene(fog(mode: "linear", near: 20, far: 5), mesh("sphere")).write(o0)\nrender(o0)',
            /far must be greater than near/i,
            'far less than near'
        )
        expectSceneError(
            'search synth\nscene(fog(near: 100), mesh("sphere")).write(o0)\nrender(o0)',
            /far must be greater than near/i,
            'near equal to default far 100'
        )
        expectSceneError(
            'search synth\nscene(fog(far: 0), mesh("sphere")).write(o0)\nrender(o0)',
            /far must be greater than near/i,
            'far equal to default near 0'
        )
    })

    test('fog() validates mode, distance, density, color, placement, and arity', () => {
        expectSceneError(
            'search synth\nscene(fog(mode: "quadratic"), mesh("sphere")).write(o0)\nrender(o0)',
            /Unknown fog mode/i,
            'invalid mode'
        )
        expectSceneError(
            'search synth\nscene(fog(distance: "manhattan"), mesh("sphere")).write(o0)\nrender(o0)',
            /Unknown fog distance/i,
            'invalid distance'
        )
        expectSceneError(
            'search synth\nscene(fog(mode: "exp", density: -0.05), mesh("sphere")).write(o0)\nrender(o0)',
            /density must be non-negative/i,
            'negative density in exp mode'
        )
        expectSceneError(
            'search synth\nscene(fog(mode: "exp2", density: -1), mesh("sphere")).write(o0)\nrender(o0)',
            /density must be non-negative/i,
            'negative density in exp2 mode'
        )
        expectSceneError(
            'search synth\nscene(fog(color: [-0.1, 0, 0]), mesh("sphere")).write(o0)\nrender(o0)',
            /non-negative/i,
            'negative color component'
        )
        expectSceneError(
            'search synth\nscene(fog(color: [1, 0]), mesh("sphere")).write(o0)\nrender(o0)',
            /3 values/i,
            'wrong color arity'
        )
        expectSceneError(
            'search synth\nscene(fog(strength: 1), mesh("sphere")).write(o0)\nrender(o0)',
            /Unknown keyword 'strength' for fog\(\)/i,
            'unknown keyword'
        )
        expectSceneError(
            'search synth\nscene(fog("linear"), mesh("sphere")).write(o0)\nrender(o0)',
            /fog\(\) takes keyword arguments only/i,
            'positional argument'
        )
        expectSceneError(
            'search synth\nscene(fog(), fog(mode: "exp"), mesh("sphere")).write(o0)\nrender(o0)',
            /Only one fog\(\) per scene is supported/i,
            'duplicate fog'
        )
        expectSceneError(
            'search synth\nscene(group(fog(), mesh("sphere"))).write(o0)\nrender(o0)',
            /fog\(\) belongs at scene\(\) level/i,
            'fog inside group'
        )
        expectSceneError(
            'search synth\nscene(fog().material(solid()), mesh("sphere")).write(o0)\nrender(o0)',
            /fog\(\) takes no links/i,
            'link on fog'
        )
        expectSceneError(
            'search synth\nfog().write(o0)\nrender(o0)',
            /only valid inside scene\(\)/i,
            'top-level fog'
        )
    })

    test('all fog fixtures compile, bind, and unparse idempotently without inventing inactive fields', () => {
        const fogFixtures = fs.readdirSync(FIXTURES_DIR)
            .filter(name => name.startsWith('fog-') && name.endsWith('.dsl'))
            .sort()
        assert.deepEqual(fogFixtures, [
            'fog-bound.dsl',
            'fog-exp.dsl',
            'fog-exp2.dsl',
            'fog-linear.dsl'
        ])

        for (const name of fogFixtures) {
            const source = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
            const { compiled, ir } = compileSceneDsl(source)
            assert.ok(ir.fog, `${name}: expected ir.fog`)

            const once = unparse(compiled)
            const recompiled = compile(once)
            assert.deepEqual(recompiled.diagnostics, [], `${name}: reparsed unparse must be clean`)
            const twice = unparse(recompiled)
            assert.equal(twice, once, `${name}: unparse must be byte-for-byte idempotent`)

            const ir2 = compileScene(recompiled)
            assert.deepEqual(ir2.fog, ir.fog, `${name}: round-trip must preserve ir.fog`)
        }

        // Canonical keyword order without inventing unauthored defaults
        const { compiled } = compileSceneDsl(
            'search synth\nscene(fog(far: 20, near: 2, mode: "linear"), mesh("sphere")).write(o0)\nrender(o0)'
        )
        const text = unparse(compiled)
        assert.match(text, /fog\(mode: "linear", near: 2, far: 20\)/)
        assert.doesNotMatch(text, /density:/, 'unauthored density must not be invented')
        assert.doesNotMatch(text, /distance:/, 'unauthored distance must not be invented')
        assert.doesNotMatch(text, /color:/, 'unauthored color must not be invented')
    })

    test('fog-bound.dsl collects and evaluates bindings across loop time', () => {
        const source = fs.readFileSync(path.join(FIXTURES_DIR, 'fog-bound.dsl'), 'utf8')
        const { ir } = compileSceneDsl(source)
        const tree = SceneTree.fromIR(ir)
        const bindings = collectBindings(tree)
        assert.equal(bindings.length, 3, 'expected bindings for color[0], near, and far')

        evaluateBindings(bindings, 0)
        const atZero = { r: tree.fog.color[0], near: tree.fog.near, far: tree.fog.far }
        evaluateBindings(bindings, 0.25)
        const atQuarter = { r: tree.fog.color[0], near: tree.fog.near, far: tree.fog.far }

        assert.ok(Math.abs(atQuarter.r - atZero.r) > 0.1, 'bound fog color[0] advances with loop time')
        assert.ok(Math.abs(atQuarter.near - atZero.near) > 0.2, 'bound fog near advances with loop time')
        assert.ok(Math.abs(atQuarter.far - atZero.far) > 0.5, 'bound fog far advances with loop time')
        assert.ok(tree.fog.far > tree.fog.near)
    })

    test('scene.fog stability and surface registration', () => {
        assert.equal(FEATURES['scene.fog'], 'experimental')
        assert.equal(SURFACE.sceneCalls.fog, 'scene.fog')
        assert.equal(SURFACE.grammar.FogCall, 'scene.fog')
        assert.equal(SURFACE.nodeTypes.fog, 'scene.fog')
        assert.equal(SURFACE.modules['scene/fog.js'], 'scene.fog')
        assert.equal(SCENE_CALL_KINDS.fog, 'sceneLevel')
    })
})

function readRenderDef(name) {
    return readEffectDefinition(path.join(REPO_ROOT, 'shaders/effects/render', name)).definition
}

function extractFamilySnapshot(globals) {
    const grouped = groupGlobalsByCategory(globals)
    const out = { categories: Object.keys(grouped), groups: {} }
    for (const [cat, entries] of Object.entries(grouped)) {
        out.groups[cat] = entries.map(([key, spec]) => ({
            key,
            label: spec?.ui?.label ?? key,
            type: spec?.type ?? null,
            widget: spec?.ui?.widget ?? (spec?.choices ? 'select' : spec?.type ?? null),
            axisOrder: spec?.type === 'vec3' || spec?.type === 'vector3' ? ['x', 'y', 'z']
                : spec?.type === 'vec2' ? ['x', 'y'] : null,
            space: spec?.ui?.space ?? null,
            units: spec?.ui?.units ?? null,
            step: spec?.step ?? null,
            domain: spec?.min !== undefined || spec?.max !== undefined ? [spec?.min ?? null, spec?.max ?? null] : null,
            default: spec?.default ?? null,
            resetBehavior: spec?.default !== undefined ? 'default' : 'none',
            choices: spec?.choices ? Object.entries(spec.choices) : null,
            unsetSemantics: spec?.default === undefined ? 'omitted' : 'default',
            bindable: spec?.type !== 'surface' && spec?.ui?.control !== false
        }))
    }
    return out
}

function verifySharedSubsequence(snapA, snapB, category, expectedKeys, recordedDifferences = {}) {
    const listA = snapA.groups[category]
    const listB = snapB.groups[category]
    assert.ok(Array.isArray(listA), `missing category '${category}' in first definition`)
    assert.ok(Array.isArray(listB), `missing category '${category}' in second definition`)
    const keysA = listA.map(item => item.key).filter(k => expectedKeys.includes(k))
    const keysB = listB.map(item => item.key).filter(k => expectedKeys.includes(k))
    assert.deepEqual(keysA, expectedKeys, `first definition '${category}' subsequence mismatch`)
    assert.deepEqual(keysB, expectedKeys, `second definition '${category}' subsequence mismatch`)

    const mapA = new Map(listA.map(item => [item.key, item]))
    const mapB = new Map(listB.map(item => [item.key, item]))
    for (const key of expectedKeys) {
        const a = mapA.get(key)
        const b = mapB.get(key)
        const allowed = new Set(recordedDifferences[key] ?? [])
        for (const attr of ['key', 'label', 'type', 'widget', 'axisOrder', 'space', 'units', 'step', 'domain', 'default', 'resetBehavior', 'choices', 'unsetSemantics', 'bindable']) {
            if (allowed.has(attr)) continue
            assert.deepEqual(a[attr], b[attr], `attribute '${attr}' mismatch on shared control '${category}.${key}'`)
        }
    }
}

describe('scene.bindings2 scene binding expansion language contract', () => {
    test('volume(vol0, threshold: osc()) compiles and preserves descriptor on unparse', () => {
        const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
scene(
  volume(vol0, threshold: osc(type: oscKind.sine, min: 0.2, max: 0.8))
).write(o0)
render(o0)
`
        const { compiled, ir } = compileSceneDsl(src)
        assert.equal(ir.nodes.length, 1)
        assert.equal(ir.nodes[0].type, 'volume')
        assert.ok(isAnimationDescriptor(ir.nodes[0].threshold), 'volume threshold must compile to an animation descriptor')
        assert.equal(ir.nodes[0].threshold.type, 'Oscillator')

        const roundTripped = unparse(compiled)
        assert.match(roundTripped, /threshold:\s*osc\(/, 'unparse must preserve osc() descriptor on volume threshold')
        const second = compile(roundTripped)
        assert.deepEqual(second.diagnostics, [])
        assert.equal(unparse(second), roundTripped, 'unparse must be idempotent')
    })

    test('§3.7 closed bindable table compiles osc, midi, audio, vec2/vec3 and preserves literal HDR/mirrored/roughness/emit contracts', () => {
        const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
gradient().write(o1)
gradient().write(o2)
scene(
  ambient: osc(type: oscKind.saw),
  exposure: midi(channel: 1),
  reflections: audio(band: audioBand.low),
  ssao: osc(type: oscKind.saw),
  ssaoRadius: midi(channel: 2),
  background: [osc(), 0.1, 0.2],
  sky: vec3(0.2, midi(channel: 1), 0.4),
  ground: [0.1, 0.2, audio(band: audioBand.mid)],
  environment(o2, intensity: audio(band: audioBand.high)),
  fog(mode: "linear", color: vec3(osc(), 0.2, 0.4), near: osc(min: 0.0001, max: 0.0002), far: osc(min: 0.0008, max: 0.001)),
  light(type: "directional", dir: vec3(osc(min: 0.6, max: 0.9), -1, 0), color: [midi(1), 1, 1], intensity: osc()),
  light(type: "point", pos: [osc(), 2, 0], color: vec3(1, audio(band: audioBand.low), 1), falloff: 1),
  light(type: "spot", pos: vec3(0, midi(1), 3), dir: [0, -1, osc(min: 0.6, max: 0.9)], angle: 40, penumbra: 0.2),
  volume(vol0, threshold: audio(band: audioBand.low)),
  mesh("sphere", id: "hdr-solid")
    .material(solid(color: [2.5, osc(), 0.5]).pbr(metallic: midi(1), roughness: audio(band: audioBand.mid)).emit(strength: osc())),
  mesh("plane", id: "mirrored-uv")
    .material(surface(o1, tint: [osc(), 1.5, 1], uvScale: vec2(osc(), -1), uvOffset: vec2(midi(1), audio(band: audioBand.low))).pbr(roughness: 0)),
  mesh("box", id: "unlit-emit")
    .material(solid(color: [1, 1, 1])),
  mesh("box", id: "bare-emit")
    .material(solid(color: [1, 1, 1]).emit())
).write(o0)
render(o0)
`
        const { compiled, ir } = compileSceneDsl(src)
        assert.ok(isAnimationDescriptor(ir.settings.ambient))
        assert.ok(isAnimationDescriptor(ir.settings.exposure))
        assert.ok(isAnimationDescriptor(ir.settings.reflections))
        assert.ok(isAnimationDescriptor(ir.settings.ssao))
        assert.ok(isAnimationDescriptor(ir.settings.ssaoRadius))
        assert.ok(isAnimationDescriptor(ir.settings.background[0]))
        assert.ok(isAnimationDescriptor(ir.settings.sky[1]))
        assert.ok(isAnimationDescriptor(ir.settings.ground[2]))
        assert.ok(isAnimationDescriptor(ir.environment.intensity))
        assert.ok(isAnimationDescriptor(ir.fog.color[0]))
        assert.ok(isAnimationDescriptor(ir.fog.near))
        assert.ok(isAnimationDescriptor(ir.fog.far))
        assert.ok(isAnimationDescriptor(ir.lights[0].direction[0]))
        assert.ok(isAnimationDescriptor(ir.lights[0].color[0]))
        assert.ok(isAnimationDescriptor(ir.lights[1].position[0]))
        assert.ok(isAnimationDescriptor(ir.lights[2].position[1]))
        assert.ok(isAnimationDescriptor(ir.lights[2].direction[2]))
        assert.ok(isAnimationDescriptor(ir.nodes[0].threshold))

        assert.equal(ir.materials.mat_0.baseColor[0], 2.5, 'literal HDR solid.color preserved')
        assert.equal(ir.materials.mat_1.baseColor[1], 1.5, 'literal HDR surface.tint preserved')
        assert.equal(ir.materials.mat_1.uvScale[1], -1, 'literal mirrored uvScale preserved')
        assert.equal(ir.materials.mat_1.pbr.roughness, 0, 'literal authored roughness 0 preserved')
        assert.equal(ir.materials.mat_2.emission, 0, 'absent emit() stays 0')
        assert.equal(ir.materials.mat_3.emission, 1, 'bare emit() stays 1')

        const text = unparse(compiled)
        const recompiled = compile(text)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(unparse(recompiled), text)

        // SceneTree.fromIR must NOT mutate ir descriptors
        const tree = SceneTree.fromIR(ir)
        const bindings = collectBindings(tree)
        assert.ok(bindings.length >= 23)
        assert.ok(isAnimationDescriptor(ir.settings.ambient), 'IR settings descriptor stays intact for audio discovery')
        assert.ok(isAnimationDescriptor(ir.materials.mat_0.emission), 'IR material descriptor stays intact')
        assert.ok(isAnimationDescriptor(ir.environment.intensity), 'IR environment descriptor stays intact')
    })

    test('§3.7 rejects non-bindable fields, implicit scalar broadcasts, and wrong light-type membership', () => {
        expectSceneError('search synth\nscene(reflectionProbe: [osc(), 0, 0], mesh("box")).write(o0)', /reflectionProbe/i, 'reflectionProbe bound')
        expectSceneError('search synth\nscene(reflectionProbe: [0, 0, 0], reflectionProbeSize: osc(), mesh("box")).write(o0)', /reflectionProbeSize/i, 'reflectionProbeSize bound')
        expectSceneError('search synth\nscene(light(type: "point", falloff: osc()), mesh("box")).write(o0)', /falloff does not accept/i, 'light falloff bound')
        expectSceneError('search synth\nscene(light(type: "spot", angle: midi(1)), mesh("box")).write(o0)', /angle does not accept/i, 'spot angle bound')
        expectSceneError('search synth\nscene(light(type: "spot", penumbra: audio(band: audioBand.low)), mesh("box")).write(o0)', /penumbra does not accept/i, 'spot penumbra bound')

        expectSceneError('search synth\nscene(light(type: "directional", dir: osc()), mesh("box")).write(o0)', /3 components|three components/i, 'light dir broadcast')
        expectSceneError('search synth\nscene(light(type: "point", pos: midi(1)), mesh("box")).write(o0)', /3 components|three components/i, 'light pos broadcast')
        expectSceneError('search synth\nscene(light(type: "point", color: audio(band: audioBand.low)), mesh("box")).write(o0)', /3 components|three components/i, 'light color broadcast')
        expectSceneError('search synth\nscene(background: osc(), mesh("box")).write(o0)', /3 components|three components/i, 'scene background broadcast')
        expectSceneError('search synth\nscene(sky: midi(1), mesh("box")).write(o0)', /3 components|three components/i, 'scene sky broadcast')
        expectSceneError('search synth\nscene(fog(color: osc()), mesh("box")).write(o0)', /3 components|three components/i, 'fog color broadcast')
        expectSceneError('search synth\nscene(mesh("box").material(solid(color: osc()))).write(o0)', /3 components|three components/i, 'solid color broadcast')
        expectSceneError('search synth\ngradient().write(o1)\nscene(mesh("plane").material(surface(o1, uvScale: osc()))).write(o0)', /2 components|two components/i, 'surface uvScale broadcast')
        expectSceneError('search synth\ngradient().write(o1)\nscene(mesh("plane").material(surface(o1, uvOffset: midi(1)))).write(o0)', /2 components|two components/i, 'surface uvOffset broadcast')

        expectSceneError('search synth\nscene(light(type: "directional", pos: [osc(), 0, 0])).write(o0)', /Unknown keyword 'pos'/i, 'directional pos rejected')
        expectSceneError('search synth\nscene(light(type: "point", dir: [osc(), -1, 0])).write(o0)', /Unknown keyword 'dir'/i, 'point dir rejected')
    })

    test('all scene.bindings2 fixtures compile, collect bindings, evaluate cleanly, and unparse idempotently', () => {
        const expected = [
            'bindings-fog.dsl',
            'bindings-light.dsl',
            'bindings-material.dsl',
            'bindings-volume-scene.dsl'
        ]
        const found = fs.readdirSync(FIXTURES_DIR)
            .filter(name => name.startsWith('bindings-') && name.endsWith('.dsl'))
            .sort()
        assert.deepEqual(found, expected)

        for (const name of expected) {
            const src = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
            const { compiled, ir } = compileSceneDsl(src)
            const tree = SceneTree.fromIR(ir)
            const bindings = collectBindings(tree)
            assert.ok(bindings.length > 0, `${name}: expected at least one binding`)
            evaluateBindings(bindings, 0)
            evaluateBindings(bindings, 0.25)
            evaluateBindings(bindings, 0.75)

            const text = unparse(compiled)
            const recompiled = compile(text)
            assert.deepEqual(recompiled.diagnostics, [], `${name}: unparsed text must recompile cleanly`)
            assert.equal(unparse(recompiled), text, `${name}: unparse must be idempotent`)
        }
    })

    test('scene.bindings2 stability and surface registration', () => {
        assert.equal(FEATURES['scene.bindings2'], 'experimental')
        assert.equal(SURFACE.sceneValues.vec2, 'scene.bindings2')
        assert.equal(SURFACE.modules['scene/binding-specs.js'], 'scene.bindings2')
    })
})

describe('scene renderer property and control-order contract', () => {
    test('render definition families preserve shared subsequences, full field attributes, and catch negative mutations', () => {
        const points = extractFamilySnapshot(readRenderDef('pointsRender').globals)
        const billboards = extractFamilySnapshot(readRenderDef('pointsBillboardRender').globals)
        const landscape = extractFamilySnapshot(readRenderDef('renderLandscape3d').globals)
        const mesh = extractFamilySnapshot(readRenderDef('meshRender').globals)
        const lit3d = extractFamilySnapshot(readRenderDef('renderLit3d').globals)
        const marcher = extractFamilySnapshot(readRenderDef('render3d').globals)

        verifySharedSubsequence(points, billboards, 'visual', ['density', 'intensity', 'inputIntensity'])
        verifySharedSubsequence(points, billboards, 'view', ['viewMode', 'rotation', 'translation', 'zoom'])

        verifySharedSubsequence(mesh, lit3d, 'view', ['rotation', 'translation', 'zoom'], {
            rotation: ['domain', 'default'],
            translation: ['default'],
            zoom: ['default']
        })
        verifySharedSubsequence(mesh, lit3d, 'diffuse', ['diffuseColor', 'diffuseIntensity'])
        verifySharedSubsequence(mesh, lit3d, 'specular', ['specularColor', 'specularIntensity', 'shininess'])
        verifySharedSubsequence(mesh, lit3d, 'rim', ['rimIntensity', 'rimPower'], {
            rimIntensity: ['label'],
            rimPower: ['label']
        })

        // Recorded cross-family observations (existing product layouts untouched)
        assert.ok(landscape.groups.general.some(c => c.key === 'zoom'), 'observation: renderLandscape3d keeps zoom in general')
        assert.ok(mesh.groups.view.some(c => c.key === 'zoom'), 'observation: meshRender keeps zoom in view')
        assert.ok(lit3d.groups.background.some(c => c.key === 'bgColor'), 'observation: renderLit3d separates background')
        assert.ok(mesh.groups.material.some(c => c.key === 'bgColor'), 'observation: meshRender keeps bgColor in material')

        const marcherThreshold = marcher.groups.general.find(c => c.key === 'threshold')
        assert.ok(marcherThreshold, 'render3d must declare threshold')
        assert.deepEqual(marcherThreshold.domain, [0, 1])
        assert.equal(marcherThreshold.default, 0.5)
        assert.equal(marcherThreshold.bindable, true)
        const marcherFiltering = marcher.groups.general.find(c => c.key === 'filtering')
        assert.ok(marcherFiltering?.choices?.some(([k]) => k === 'isosurface'))
        assert.ok(marcherFiltering?.choices?.some(([k]) => k === 'voxel'))

        // Negative mutation checks (each fails for the right reason)
        const badCategory = structuredClone(billboards)
        badCategory.groups.other = badCategory.groups.view
        delete badCategory.groups.view
        assert.throws(
            () => verifySharedSubsequence(points, badCategory, 'view', ['viewMode', 'rotation', 'translation', 'zoom']),
            /missing category 'view'/
        )

        const swapped = structuredClone(billboards)
        const idxA = swapped.groups.visual.findIndex(c => c.key === 'density')
        const idxB = swapped.groups.visual.findIndex(c => c.key === 'intensity')
        ;[swapped.groups.visual[idxA], swapped.groups.visual[idxB]] = [swapped.groups.visual[idxB], swapped.groups.visual[idxA]]
        assert.throws(
            () => verifySharedSubsequence(points, swapped, 'visual', ['density', 'intensity', 'inputIntensity']),
            /subsequence mismatch/
        )

        const rescaled = structuredClone(lit3d)
        const specItem = rescaled.groups.specular.find(c => c.key === 'shininess')
        specItem.domain = [0, 500]
        assert.throws(
            () => verifySharedSubsequence(mesh, rescaled, 'specular', ['specularColor', 'specularIntensity', 'shininess']),
            /attribute 'domain' mismatch/
        )

        const unbindable = structuredClone(billboards)
        const dens = unbindable.groups.visual.find(c => c.key === 'density')
        dens.bindable = false
        assert.throws(
            () => verifySharedSubsequence(points, unbindable, 'visual', ['density', 'intensity', 'inputIntensity']),
            /attribute 'bindable' mismatch/
        )
    })
})

describe('Scene instancing language, fixture, and surface contract', () => {
    test('instancing-basic.dsl compiles, exposes instanced_template, and unparses idempotently', () => {
        const fixturePath = path.join(FIXTURES_DIR, 'instancing-basic.dsl')
        assert.ok(fs.existsSync(fixturePath), 'instancing-basic.dsl must exist')
        const source = fs.readFileSync(fixturePath, 'utf8')
        const { compiled, ir } = compileSceneDsl(source)

        const templateNode = ir.nodes.find((node) => node.id === 'instanced_template')
        assert.ok(templateNode, 'instanced_template mesh node must be present')
        assert.equal(templateNode.meshType, 'box')
        assert.deepEqual(templateNode.meshParams.size, [0.75, 0.75, 0.75])
        assert.equal(ir.settings.ssao, 0)
        assert.equal(ir.settings.reflections, 0)

        const once = unparse(compiled)
        const recompiled = compile(once)
        assert.deepEqual(recompiled.diagnostics, [])
        const twice = unparse(recompiled)
        assert.equal(twice, once, 'instancing-basic.dsl unparse must be byte-for-byte idempotent')
    })

    test('scene.instancing stability registration and documentation anchors are consistent', () => {
        assert.equal(FEATURES['scene.instancing'], 'experimental')
        assert.equal(SURFACE.modules['rendering/mesh-instancing.js'], 'scene.instancing')

        const repoRoot = path.resolve(__dirname, '../..')
        const sceneDoc = fs.readFileSync(path.join(repoRoot, 'docs/shaders/scene.rst'), 'utf8')
        const langDoc = fs.readFileSync(path.join(repoRoot, 'docs/shaders/language.rst'), 'utf8')
        assert.ok(sceneDoc.includes('.. _shader-scene-instancing:'), 'scene.rst must document shader-scene-instancing')
        assert.ok(sceneDoc.includes('.. stability:begin scene.instancing'), 'scene.rst must include scene.instancing stability region')
        assert.ok(langDoc.includes('scene.instancing'), 'language.rst must reference scene.instancing')
    })
})

describe('Scene replicate() language, defaults, diagnostics, and fixture contract', () => {
    test('probe: replicate(copies: 2, mesh("box")) parses, unparses canonically, and expands both endpoint transforms', () => {
        const source = 'search synth\nscene(replicate(copies: 2, mesh("box"))).write(o0)\nrender(o0)\n'
        const { compiled, ir } = compileSceneDsl(source)
        assert.equal(SCENE_CALL_KINDS.replicate, 'node')

        const repNode = ir.nodes.find((node) => node.type === 'replicate')
        assert.ok(repNode, 'expected replicate IR node')
        assert.equal(repNode.copies, 2)
        assert.deepEqual(repNode.origin, [0, 0, 0])
        assert.deepEqual(repNode.translation, [0, 0, 0])
        assert.deepEqual(repNode.rotation, [0, 0, 0])
        assert.deepEqual(repNode.orientation, [0, 0, 0])
        assert.deepEqual(repNode.scale, [1, 1, 1])
        assert.equal(repNode.curve, 'linear')
        assert.equal(repNode.mode, 'lerp')
        assert.equal(repNode.children.length, 1)
        assert.equal(ir.nodes[repNode.children[0]].type, 'mesh')
        assert.equal(ir.nodes[repNode.children[0]].meshType, 'box')

        const canonical = unparse(compiled)
        assert.match(canonical, /replicate\(\n\s+copies: 2,\n\s+mesh\("box"\)\n\s+\)/)
        assert.doesNotMatch(canonical, /origin:|translation:|rotation:|orientation:|curve:|mode:/)
        const recompiled = compile(canonical)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(unparse(recompiled), canonical)
        assert.deepEqual(compileScene(recompiled), ir)

        const tree = SceneTree.fromIR(ir)
        assert.equal(tree.hasReplicateNodes, true)
        const expanded = tree.expandReplicatedInstances()
        assert.equal(expanded.size, 1)
        const [records] = expanded.values()
        assert.equal(records.length, 2)
        assert.deepEqual(records.map((r) => r.indexPath), [[0], [1]])
        const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
        assert.deepEqual(Array.from(records[0].worldMatrix), identity)
        assert.deepEqual(Array.from(records[1].worldMatrix), identity)

        // Endpoint transforms for a translated two-copy replicate
        const translated = compileSceneDsl(
            'search synth\nscene(replicate(copies: 2, origin: [1, 0, 0], translation: [4, 2, -1], scale: [2, 1, 0.5], mesh("box"))).write(o0)\nrender(o0)\n'
        )
        const [tRecs] = SceneTree.fromIR(translated.ir).expandReplicatedInstances().values()
        assert.equal(tRecs.length, 2)
        assert.deepEqual([tRecs[0].worldMatrix[12], tRecs[0].worldMatrix[13], tRecs[0].worldMatrix[14]], [1, 0, 0])
        assert.deepEqual([tRecs[1].worldMatrix[12], tRecs[1].worldMatrix[13], tRecs[1].worldMatrix[14]], [5, 2, -1])
        assert.equal(tRecs[0].worldMatrix[0], 1)
        assert.equal(tRecs[1].worldMatrix[0], 2)
        assert.equal(tRecs[1].worldMatrix[10], 0.5)
    })

    const source = children => `search synth\nscene(${children}).write(o0)\nrender(o0)\n`
    const treeFor = children => SceneTree.fromIR(compileSceneDsl(source(children)).ir)
    const records = children => treeFor(children).expandReplicatedInstances().values().next().value
    const fixture = name => fs.readFileSync(path.join(FIXTURES_DIR, 'replicate-' + name + '.dsl'), 'utf8')
    const near = (value, expected) => assert.ok(Math.abs(value - expected) < 1e-6, `${value} != ${expected}`)

    test('replicate fixtures preserve canonical text, template ids, paths and authored fields', () => {
        assert.equal(SURFACE.sceneCalls.replicate, 'scene.instancing')
        assert.equal(SURFACE.nodeTypes.replicate, 'scene.instancing')
        assert.equal(SURFACE.grammar.ReplicateCall, 'scene.instancing')
        for (const [name, count, id] of [['line', 5, 0], ['ring', 4, false], ['nested', 6], ['limits', 16385]]) {
            const { scene, text } = hierarchyRoundTrip(fixture(name))
            const tree = SceneTree.fromIR(scene)
            const [[mesh, copies]] = tree.expandReplicatedInstances()
            assert.equal(copies.length, count)
            assert.equal(mesh.instances, copies)
            if (id !== undefined) assert.equal(tree.getById(id), mesh)
            if (name === 'line') assert.match(text, /scale: \[0\.5, 0\.5, 0\.5\]/)
            if (name === 'nested') {
                assert.deepEqual(copies.map(c => c.indexPath), [[0, 0], [0, 1], [0, 2], [1, 0], [1, 1], [1, 2]])
                for (const { indexPath: [i, j], worldMatrix: m } of copies) {
                    near(m[12], 1 - j)
                    near(m[13], i - 0.5)
                    near(m[2], j === 1 ? 1 : -1)
                }
            }
        }
        const { text } = hierarchyRoundTrip(source(`replicate(mode: "step", copies: 2,
            // preserve this template
            mesh("box", id: "mark"))`))
        assert.ok(text.indexOf('copies:') < text.indexOf('mode:'))
        assert.match(text, /preserve this template/)
    })

    test('single-copy origin and noncommuting local, orbital and parent rotations', () => {
        const [a] = records('replicate(origin: [3, 2, -1], translation: [2, 0, 0], scale: 0.25, mesh("box"))')
        assert.deepEqual([...a.worldMatrix.slice(12)], [3, 2, -1, 1])
        assert.equal(a.worldMatrix[0], 1)
        const [, b] = records(`group(rot: [90, 0, 0],
          replicate(copies: 2, scale: [2, 3, 4], orientation: [0, 0, 90],
            origin: [1, 0, 0], rotation: [0, 90, 0], translation: [0, 0, 3],
            mesh("box", pos: [1, 0, 0], rot: [0, 0, 90])))`)
        // (1,0,0) -> (0,2,0) -> (1,2,0) -> (0,2,-1) -> (0,2,2) -> (0,-2,2).
        for (const [i, value] of [0, -2, 2].entries()) near(b.worldMatrix[12 + i], value)
        near(b.worldMatrix[1], -3)
    })

    test('all curves have exact endpoints and the specified interior progression', () => {
        const expected = { linear: 0.25, quadIn: 1 / 16, quadOut: 7 / 16, quadInOut: 1 / 8,
            cubicInOut: 1 / 16, expIn: (2 ** 2.5 - 1) / 1023, expOut: 1 - (2 ** 7.5 - 1) / 1023,
            sineInOut: (1 - Math.SQRT1_2) / 2 }
        assert.deepEqual(Object.keys(REPLICATE_CURVES).sort(), Object.keys(expected).sort())
        for (const [curve, u] of Object.entries(expected)) {
            assert.equal(REPLICATE_CURVES[curve](0), 0)
            assert.equal(REPLICATE_CURVES[curve](1), 1)
            const copies = records(`replicate(copies: 5, translation: [4, 0, 0], scale: 0.8, curve: "${curve}", mesh("box"))`)
            assert.equal(copies[0].worldMatrix[0], 1)
            near(copies[1].worldMatrix[0], (1 - u) + u * 0.8)
            near(copies[1].worldMatrix[12], 4 * u)
            assert.equal(copies[4].worldMatrix[0], Math.fround(0.8))
            assert.equal(copies[4].worldMatrix[12], 4)
        }
    })

    test('step mode ignores easing and raises signed factors to the integer index', () => {
        const copies = records(`replicate(copies: 8, mode: "step", curve: "expIn", translation: [2, 0, 0],
            scale: [0.8, -1, 1], mesh("box", scale: [1, -1, 1]))`)
        near(copies[5].worldMatrix[0], 0.32768)
        near(copies[7].worldMatrix[0], 0.2097152)
        for (const [k, { worldMatrix: m }] of copies.entries()) {
            assert.equal(m[12], k * 2)
            assert.equal(m[5], k % 2 === 0 ? -1 : 1)
        }
    })

    test('nested and direct volume refusals, syntax and static transform errors', () => {
        const volumeError = /replicate\(\)\/iterate\(\) does not support volume\(\) in Phase 1/
        expectSceneError(fixture('volume-error'), volumeError, 'nested volume')
        for (const [child, error] of [
            ['volume(vol0)', volumeError],
            ['group(light())', /accepts only/],
            ['camera()', /accepts only/],
            ['group()', /mesh descendant/],
            ['', /requires/],
            ['offset: [0, 0, 0], mesh("box")', /Unknown keyword/],
            ['mode: "Step", mesh("box")', /mode/],
            ['curve: "toString", mesh("box")', /curve/],
            ['scale: [1, 2], mesh("box")', /scale/],
            ['scale: 0, mesh("box")', /\[0\] scale.*zero/],
            ['copies: 2, scale: -2, mesh("box")', /\[1\] scale.*crosses zero/],
            ['copies: 2, scale: -2, translation: [osc(), 0, 0], mesh("box")', /scale.*crosses zero/],
            ['copies: 2, replicate(copies: 2, scale: [0.000000000000000000000000000000000000001, 1, 1], mesh("box"))', /\[0,1\].*float32/],
            ['copies: 3, mode: "step", scale: 10000000000000000000000000, mesh("box")', /\[2\] scale.*finite/],
            ['copies: 4, mode: "step", scale: 0.0000000000000001, mesh("box")', /\[3\] scale.*zero/],
            ['copies: 2, scale: [0.00000000000000000001, 1, 1], mesh("box", scale: [0.00000000000000000001, 1, 1])', /\[1\].*float32/]
        ]) expectSceneError(source(`replicate(${child})`), error, child)
        for (const n of ['0', '-1', '2.5', '65536', 'osc()']) {
            expectSceneError(source(`replicate(copies: ${n}, mesh("box"))`), /copies/, n)
        }
    })

    test('checked products, sibling totals, reflected workloads and effective batch keys', () => {
        const reject = (child, regex) => expectSceneError(source(child), regex, child.slice(0, 60))
        const scopes = n => 'replicate('.repeat(n) + 'mesh("box")' + ')'.repeat(n)
        assert.deepEqual(records(scopes(4))[0].indexPath, [0, 0, 0, 0])
        reject(scopes(5), /depth/)
        reject('replicate(copies: 256, replicate(copies: 256, mesh("box")))', /65535/)
        reject(Array(64).fill('replicate(copies: 1024, group(mesh("box")))').join(', '), /65535/)
        reject('replicate(copies: 65535, mesh("sphere", segments: 512))', /vertex workload/)
        reject('reflectionProbe: [0, 0, 0], replicate(copies: 20000, mesh("sphere"))', /7 views/)
        const boxes = Array.from({ length: 129 }, (_, i) => `mesh("sphere", radius: ${i + 1}, segments: 3)`)
        reject(`replicate(copies: 2, mode: "step", scale: [-1, 1, 1], ${boxes.join(', ')})`, /batch key count.*256/)
        reject(`replicate(copies: 2, translation: [osc(), 0, 0], mode: "step", scale: [-1, 1, 1],
            ${boxes.join(', ')})`, /batch key count.*256/)
        assert.equal(records('replicate(copies: 65535, mesh("box"))').length, 65535)
        const loaded = compileSceneDsl(source('replicate(copies: 65535, mesh(mesh0))')).ir
        assert.throws(() => SceneTree.fromIR(loaded, new Map([['mesh0', { snapshot: { vertexCount: 5000 } }]])), /vertex workload/)
    })

    test('budgeted de-indexed vertex counts match generated indices', () => {
        for (const dsl of ['"plane"', '"box"', '"sphere"', '"sphere", segments: 3', '"cylinder", segments: 7',
            '"torus"', '"cone"', '"capsule"', '"capsule", height: 1', '"icosphere"', '"grid", segX: 3, segY: 4']) {
            const { ir } = compileSceneDsl(source(`replicate(copies: 3, mesh(${dsl}))`))
            const { meshType, meshParams } = ir.nodes[1]
            const { geo } = createMeshGeometry(meshType, meshParams)
            assert.equal(createReplicationPlan(ir).budget.totalVerticesPerView, 3 * geo.indices.length, dsl)
        }
    })

    test('live fields and animated templates keep copy identity and publish only complete frames', () => {
        const { scene } = hierarchyRoundTrip(source(`group(pos: [1, 0, 0],
            replicate(id: 0, copies: 2, translation: [osc(type: sine, min: 0, max: 1), 0, 0],
              replicate(id: false, copies: 2, scale: [osc(type: sine, min: 0.5, max: 1), 1, 1],
                mesh("box", id: "leaf", pos: [1, 0, 0]))))`))
        const tree = SceneTree.fromIR(scene)
        const bindings = collectBindings(tree)
        assert.equal(bindings.length, 2)
        const mesh = tree.getById('leaf')
        const inner = tree.getById(false).replication
        const at = t => {
            evaluateBindings(bindings, t)
            const copies = tree.expandReplicatedInstances().get(mesh)
            assert.deepEqual(copies.map(c => c.indexPath), [[0, 0], [0, 1], [1, 0], [1, 1]])
            return copies[3].worldMatrix[12]
        }
        const first = at(0)
        assert.notEqual(at(0.25), first)
        assert.equal(at(0), first)
        assert.ok(isAnimationDescriptor(scene.nodes[1].translation[0]))
        const valid = mesh.instances
        mesh.position[0] += 1
        for (const [value, pattern] of [[0, /\[0,0\] scale/], [-2, /\[0,1\] scale.*crosses zero/],
            [Infinity, /\[0,0\] scale/], [1e-39, /\[0,1\].*float32/]]) {
            inner.scale[0] = value
            assert.throws(() => tree.expandReplicatedInstances(), pattern)
            assert.equal(mesh.instances, valid)
            assert.equal(valid[0].worldMatrix[12], 2)
        }
        assert.equal(at(0), first + inner.scale[0])
    })
})

describe('Scene iterate() and named binders language contract', () => {
    const expandIter = (ir, loadedMeshes = null) => {
        const tree = SceneTree.fromIR(ir, loadedMeshes)
        const expanded = tree.expandReplicatedInstances()
        return { tree, expanded }
    }

    test('iterate(i: N, mesh("box")) exposes i.index, i.pos and i.count at counts 1 and 2 and unparses canonically', () => {
        assert.equal(SCENE_CALL_KINDS.iterate, 'node', 'SCENE_CALL_KINDS must declare iterate')

        const probeBare = compileSceneDsl(`search synth
scene(iterate(i: 2, mesh("box"))).write(o0)
render(o0)`)
        const bareMeshes = probeBare.ir.nodes.filter(n => n.type === 'mesh')
        assert.equal(bareMeshes.length, 1, 'bare iterate(i: 2, mesh("box")) emits one instanced mesh template')
        assert.equal(bareMeshes[0].meshType, 'box')
        const [bareCopies] = expandIter(probeBare.ir).expanded.values()
        assert.equal(bareCopies.length, 2, 'bare probe expands to 2 instances')
        assert.deepEqual(bareCopies.map(r => r.indexPath), [[0], [1]])
        const bareText = unparse(probeBare.compiled)
        assert.match(bareText, /iterate\(\s*i:\s*2,\s*mesh\("box"\)\s*\)/, 'canonical unparse preserves binder name and count')
        const bareRecompiled = compile(bareText)
        assert.deepEqual(bareRecompiled.diagnostics, [])
        assert.equal(unparse(bareRecompiled), bareText, 'bare probe unparse must be byte-for-byte idempotent')

        const count1 = compileSceneDsl(`search synth
scene(
  iterate(i: 1,
    mesh("box", pos: [i.index, i.pos, i.count])
  )
).write(o0)
render(o0)`)
        const [copies1] = expandIter(count1.ir).expanded.values()
        assert.equal(copies1.length, 1)
        assert.deepEqual(copies1[0].indexPath, [0])
        assert.deepEqual([copies1[0].worldMatrix[12], copies1[0].worldMatrix[13], copies1[0].worldMatrix[14]], [0, 0, 1])

        const count2 = compileSceneDsl(`search synth
scene(
  iterate(i: 2,
    mesh("box", pos: [i.index, i.pos, i.count])
  )
).write(o0)
render(o0)`)
        const [copies2] = expandIter(count2.ir).expanded.values()
        assert.equal(copies2.length, 2)
        assert.deepEqual(copies2[0].indexPath, [0])
        assert.deepEqual([copies2[0].worldMatrix[12], copies2[0].worldMatrix[13], copies2[0].worldMatrix[14]], [0, 0, 2])
        assert.deepEqual(copies2[1].indexPath, [1])
        assert.deepEqual([copies2[1].worldMatrix[12], copies2[1].worldMatrix[13], copies2[1].worldMatrix[14]], [1, 1, 2])

        const text2 = unparse(count2.compiled)
        assert.match(text2, /iterate\(\s*i:\s*2,/)
        assert.match(text2, /pos:\s*\[i\.index,\s*i\.pos,\s*i\.count\]/)
        const recompiled2 = compile(text2)
        assert.deepEqual(recompiled2.diagnostics, [])
        assert.equal(unparse(recompiled2), text2, 'binder probe unparse must be byte-for-byte idempotent')
        assert.deepEqual(compileScene(recompiled2), count2.ir, 'binder probe round-trip preserves compiled IR')
    })

    test('all valid iterate fixtures compile, expand exact instance counts, and unparse idempotently', () => {
        const expectedValid = [
            ['iterate-grid.dsl', 1, 20, ['grid_cell']],
            ['iterate-nested.dsl', 1, 30, ['ring_node']],
            ['iterate-material.dsl', 3, 15, ['inherited_box', 'override_sphere', 'textured_tile']],
            ['iterate-print.dsl', 2, 14, ['line-print', 'ring-print']]
        ]
        const found = fs.readdirSync(FIXTURES_DIR)
            .filter(name => name.startsWith('iterate-') && name.endsWith('.dsl'))
            .sort()
        assert.deepEqual(found, [
            'iterate-grid.dsl',
            'iterate-material.dsl',
            'iterate-nested.dsl',
            'iterate-print.dsl',
            'iterate-scope-errors.dsl'
        ])

        for (const [name, expectedTemplates, expectedInstances, expectedIds] of expectedValid) {
            const source = fs.readFileSync(path.join(FIXTURES_DIR, name), 'utf8')
            const { compiled, ir } = compileSceneDsl(source)
            const meshes = ir.nodes.filter(n => n.type === 'mesh')
            assert.equal(meshes.length, expectedTemplates, `${name}: template count`)
            assert.deepEqual(meshes.map(m => m.id), expectedIds, `${name}: template ids`)
            const { expanded } = expandIter(ir)
            let total = 0
            for (const copies of expanded.values()) total += copies.length
            assert.equal(total, expectedInstances, `${name}: total instances`)

            const once = unparse(compiled)
            const recompiled = compile(once)
            assert.deepEqual(recompiled.diagnostics, [], `${name}: reparsed unparse must be clean`)
            assert.equal(unparse(recompiled), once, `${name}: unparse must be byte-for-byte idempotent`)
            assert.deepEqual(compileScene(recompiled), ir, `${name}: round-trip preserves compiled IR`)
        }
    })

    test('preserves authored binder names, comments, let refs, sibling reuse, and template ids (0 and false)', () => {
        const src = `search synth
let n = 3
let step = 1.5
scene(
  // first iterator
  iterate(row: n,
    mesh("box", id: 0, pos: [row.index * step, row.pos, 0])
  ),
  // sibling reuses same binder name after scope closes
  iterate(row: 2,
    mesh("sphere", id: false, pos: [-row.pos, 1, 0])
  )
).write(o0)
render(o0)`
        const { compiled, ir } = compileSceneDsl(src)
        const { tree } = expandIter(ir)
        const zeroMesh = tree.getById(0)
        const falseMesh = tree.getById(false)
        assert.ok(zeroMesh && falseMesh, 'zero and false template ids survive iterate() compilation')
        assert.equal(zeroMesh.instances.length, 3)
        assert.deepEqual(zeroMesh.instances.map(r => [r.worldMatrix[12], r.worldMatrix[13], r.worldMatrix[14]]), [
            [0, 0, 0],
            [1.5, 0.5, 0],
            [3, 1, 0]
        ])
        assert.equal(falseMesh.instances.length, 2)
        assert.deepEqual(falseMesh.instances.map(r => [r.worldMatrix[12], r.worldMatrix[13], r.worldMatrix[14]]), [
            [0, 1, 0],
            [-1, 1, 0]
        ])

        const text = unparse(compiled)
        assert.match(text, /row:\s*n,/)
        assert.match(text, /row\.index \* step/)
        assert.match(text, /first iterator/)
        assert.match(text, /sibling reuses same binder name/)
        const recompiled = compile(text)
        assert.deepEqual(recompiled.diagnostics, [])
        assert.equal(unparse(recompiled), text)
    })

    test('unknown, escaped, shadowed, and assigned binders report diagnostics with source positions', () => {
        const expectLocatedError = (source, pattern, label) => {
            try {
                const compiled = compile(source)
                if (compiled.diagnostics.length > 0) {
                    const diag = compiled.diagnostics[0]
                    assert.match(diag.message, pattern, `${label}: diagnostic message`)
                    assert.ok(diag.location && diag.location.line > 0, `${label}: expected positive line`)
                    return
                }
                compileScene(compiled)
                assert.fail(`${label}: expected failure matching ${pattern}`)
            } catch (err) {
                assert.match(err.message, pattern, `${label}: error message`)
                assert.match(err.message, /at line [1-9]\d* col [1-9]\d*/, `${label}: expected source position in '${err.message}'`)
            }
        }

        // Invalid fixture
        const scopeFixture = fs.readFileSync(path.join(FIXTURES_DIR, 'iterate-scope-errors.dsl'), 'utf8')
        expectLocatedError(scopeFixture, /shadows outer binder 'i'/i, 'iterate-scope-errors.dsl shadowed binder')

        // Shadowed binder
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, iterate(i: 3, mesh("box")))).write(o0)',
            /shadows outer binder 'i'/i,
            'nested shadowed binder'
        )

        // Unknown binder & unknown property & bare binder
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box", pos: [j.index, 0, 0]))).write(o0)',
            /Unknown iterate\(\) binder 'j'/i,
            'unknown binder j.index'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box", pos: [i.foo, 0, 0]))).write(o0)',
            /Unknown binder property 'i\.foo'/i,
            'unknown binder property i.foo'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box", pos: [i, 0, 0]))).write(o0)',
            /must be read as 'i\.index', 'i\.pos' or 'i\.count'/i,
            'bare binder i'
        )
        expectLocatedError(
            'search synth\nlet i = 5\nscene(iterate(i: 2, mesh("box", pos: [i, 0, 0]))).write(o0)',
            /must be read as 'i\.index', 'i\.pos' or 'i\.count'/i,
            'outer let i must not silently satisfy bare binder i inside iterate'
        )

        // Escaped binders (sibling after, setting before, sibling iterate, outer let capture)
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box")), mesh("sphere", pos: [i.index, 0, 0])).write(o0)',
            /binder 'i' escaped/i,
            'escaped binder in sibling mesh'
        )
        expectLocatedError(
            'search synth\nscene(ambient: i.pos, iterate(i: 2, mesh("box"))).write(o0)',
            /binder 'i' escaped/i,
            'escaped binder in scene setting'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box")), iterate(j: 2, mesh("box", pos: [i.index, 0, 0]))).write(o0)',
            /binder 'i' escaped/i,
            'escaped binder in later sibling iterate'
        )
        expectLocatedError(
            'search synth\nlet escaped = i.index\nscene(iterate(i: 2, mesh("box", pos: [escaped, 0, 0]))).write(o0)',
            /not in lexical scope|escaped/i,
            'outer let cannot dynamically capture lexical binder'
        )

        // Assigned binders
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, i = 3, mesh("box"))).write(o0)',
            /Cannot assign to 'i'/i,
            'direct binder assignment i = 3'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, i.index = 3, mesh("box"))).write(o0)',
            /Cannot assign to 'i\.index'/i,
            'binder property assignment i.index = 3'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, mesh("box", pos: [i.index = 3, 0, 0]))).write(o0)',
            /Cannot assign to 'i\.index'/i,
            'binder property assignment inside array'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, let i = 3, mesh("box"))).write(o0)',
            /Cannot assign or declare a binder/i,
            'let assignment inside iterate'
        )
        expectLocatedError(
            'search synth\nscene(iterate(i: 2, i: 3, mesh("box"))).write(o0)',
            /Cannot reassign iterate\(\) binder 'i'/i,
            'duplicate binder keyword reassignment'
        )
        // Assignment outside iterate() in scene() does not falsely claim iterate() binder immutability
        expectLocatedError(
            'search synth\nscene(mesh("box", pos: [x = 1, 0, 0])).write(o0)',
            /Cannot assign to 'x' inside scene\(\)/i,
            'non-binder assignment outside iterate()'
        )
    })

    test('forbidden subtrees inside iterate() are rejected directly, via group(), and via part, with one legal sibling outside', () => {
        const cases = [
            ['volume direct', 'search synth, synth3d\nnoise3d().write3d(vol0, geo0)\nscene(volume(vol0), iterate(i: 2, volume(vol0))).write(o0)', /does not support volume\(\) in Phase 1/i],
            ['volume via group', 'search synth, synth3d\nnoise3d().write3d(vol0, geo0)\nscene(volume(vol0), iterate(i: 2, group(volume(vol0)))).write(o0)', /does not support volume\(\) in Phase 1/i],
            ['volume via part', 'search synth, synth3d\nnoise3d().write3d(vol0, geo0)\npart badVol { volume(vol0) }\nscene(volume(vol0), iterate(i: 2, use(badVol))).write(o0)', /volume\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['camera direct', 'search synth\nscene(camera(pos: [0, 0, 5]), iterate(i: 2, camera())).write(o0)', /camera\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['camera via group', 'search synth\nscene(camera(pos: [0, 0, 5]), iterate(i: 2, group(camera()))).write(o0)', /camera\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['camera via part', 'search synth\npart badCam { camera() }\nscene(camera(pos: [0, 0, 5]), iterate(i: 2, use(badCam))).write(o0)', /camera\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['light direct', 'search synth\nscene(light(type: "directional"), iterate(i: 2, light(type: "point"))).write(o0)', /light\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['light via group', 'search synth\nscene(light(type: "directional"), iterate(i: 2, group(light(type: "point")))).write(o0)', /light\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['light via part', 'search synth\npart badLight { light(type: "point") }\nscene(light(type: "directional"), iterate(i: 2, use(badLight))).write(o0)', /light\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['environment direct', 'search synth\ngradient().write(o1)\nscene(environment(o1), iterate(i: 2, environment(o1))).write(o0)', /environment\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['environment via group', 'search synth\ngradient().write(o1)\nscene(environment(o1), iterate(i: 2, group(environment(o1)))).write(o0)', /environment\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['environment via part', 'search synth\ngradient().write(o1)\npart badEnv { environment(o1) }\nscene(environment(o1), iterate(i: 2, use(badEnv))).write(o0)', /environment\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['fog direct', 'search synth\nscene(fog(), iterate(i: 2, fog())).write(o0)', /fog\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['fog via group', 'search synth\nscene(fog(), iterate(i: 2, group(fog()))).write(o0)', /fog\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['fog via part', 'search synth\npart badFog { fog() }\nscene(fog(), iterate(i: 2, use(badFog))).write(o0)', /fog\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['reflector on mesh', 'search synth\nscene(mesh("plane").reflector(), iterate(i: 2, mesh("plane").reflector())).write(o0)', /reflector\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['reflector via group', 'search synth\nscene(mesh("plane").reflector(), iterate(i: 2, group(mesh("plane").reflector()))).write(o0)', /reflector\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['reflector via part', 'search synth\npart badRef { mesh("plane").reflector() }\nscene(mesh("plane").reflector(), iterate(i: 2, use(badRef))).write(o0)', /reflector\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['reflector on iterate', 'search synth\nscene(mesh("plane").reflector(), iterate(i: 2, mesh("plane")).reflector()).write(o0)', /reflector\(\) is not allowed inside replicate\(\)\/iterate\(\)/i],
            ['camera via nested part and group', 'search synth\npart innerCam { camera() }\npart wrapCam { group(use(innerCam)) }\nscene(camera(pos: [0, 0, 5]), iterate(i: 2, use(wrapCam))).write(o0)', /camera\(\) is not allowed inside replicate\(\)\/iterate\(\)/i]
        ]
        for (const [label, source, pattern] of cases) {
            expectSceneError(source, pattern, label)
        }
    })

    test('iterate() and replicate() share one instancing pipeline, cross-nesting, combined budgets, and static checks', () => {
        expectSceneError('search synth\niterate(i: 2, mesh("box")).write(o0)', /only valid inside scene\(\)/i, 'top-level iterate')
        expectSceneError('search synth\nscene(iterate(mesh("box"))).write(o0)', /iterate\(\) requires a binder keyword/i, 'missing binder')
        expectSceneError('search synth\nscene(iterate(mesh("box"), i: 2)).write(o0)', /binder keyword must be the first argument/i, 'positional before binder')
        expectSceneError('search synth\nscene(iterate(i: 2, j: 3, mesh("box"))).write(o0)', /only one binder keyword/i, 'two binder keywords')
        expectSceneError('search synth\nscene(iterate(i: 0, mesh("box"))).write(o0)', /integer between 1 and 65535/i, 'count 0')
        expectSceneError('search synth\nscene(iterate(i: -1, mesh("box"))).write(o0)', /integer between 1 and 65535/i, 'count -1')
        expectSceneError('search synth\nscene(iterate(i: 2.5, mesh("box"))).write(o0)', /integer between 1 and 65535/i, 'fractional count')
        expectSceneError('search synth\nscene(iterate(i: 65536, mesh("box"))).write(o0)', /integer between 1 and 65535/i, 'count 65536')
        expectSceneError('search synth\nscene(iterate(i: osc(), mesh("box"))).write(o0)', /compile-time integer/i, 'osc count')
        expectSceneError('search synth\nscene(iterate(mesh: 2, mesh("box"))).write(o0)', /Invalid iterate\(\) binder name/i, 'reserved binder name')
        expectSceneError('search synth\nscene(iterate(i: 2, mesh("box", size: [i.pos + 1, 1, 1]))).write(o0)', /geometry parameter 'size' cannot reference iterate\(\) binder 'i'/i, 'binder in geometry param')

        // Cross-nesting: iterate() inside replicate() and replicate() inside iterate() share one path
        const repOuter = compileSceneDsl('search synth\nscene(camera(projection: "orthographic"), replicate(copies: 2, translation: [1, 0, 0], iterate(i: 2, mesh("box", pos: [0, i.pos, 0])))).write(o0)\nrender(o0)')
        const [repOuterCopies] = expandIter(repOuter.ir).expanded.values()
        assert.deepEqual(repOuterCopies.map(r => r.indexPath), [[0, 0], [0, 1], [1, 0], [1, 1]])
        assert.deepEqual(repOuterCopies.map(r => [r.worldMatrix[12], r.worldMatrix[13]]), [[0, 0], [0, 1], [1, 0], [1, 1]])

        const iterOuter = compileSceneDsl('search synth\nscene(camera(projection: "orthographic"), iterate(i: 2, replicate(copies: 2, translation: [1 + i.pos, 0, 0], mesh("box", pos: [0, i.pos, 0])))).write(o0)\nrender(o0)')
        const [iterOuterCopies] = expandIter(iterOuter.ir).expanded.values()
        assert.deepEqual(iterOuterCopies.map(r => r.indexPath), [[0, 0], [0, 1], [1, 0], [1, 1]])
        assert.deepEqual(iterOuterCopies.map(r => [r.worldMatrix[12], r.worldMatrix[13]]), [[0, 0], [1, 0], [0, 1], [2, 1]])

        // Nesting depth 4 passes (pure and mixed); 5 rejected before expansion
        const depth4 = compileSceneDsl('search synth\nscene(iterate(a: 2, iterate(b: 2, iterate(c: 2, iterate(d: 2, mesh("box", pos: [a.index, b.index, c.index + d.index])))))).write(o0)')
        const [depth4Copies] = expandIter(depth4.ir).expanded.values()
        assert.equal(depth4Copies.length, 16)
        expectSceneError(
            'search synth\nscene(iterate(a: 2, iterate(b: 2, iterate(c: 2, iterate(d: 2, iterate(e: 2, mesh("box"))))))).write(o0)',
            /nesting depth 5 exceeds the maximum of 4/i,
            'depth 5 rejected'
        )
        expectSceneError(
            'search synth\nscene(replicate(copies: 2, iterate(a: 2, replicate(copies: 2, iterate(b: 2, replicate(copies: 2, mesh("box"))))))).write(o0)',
            /nesting depth 5 exceeds the maximum of 4/i,
            'mixed depth 5 rejected'
        )

        // Shared scene budgets across iterate() and replicate(): 65535 instances, vertex workload, multi-view, loaded mesh, 256 batch keys
        expectSceneError(
            'search synth\nscene(iterate(a: 256, iterate(b: 257, mesh("box")))).write(o0)',
            /65792.*65535/i,
            'iterate instance cap exceeded'
        )
        expectSceneError(
            'search synth\nscene(replicate(copies: 40000, mesh("box")), iterate(i: 40000, mesh("box", pos: [i.pos, 0, 0]))).write(o0)',
            /80000.*65535/i,
            'combined replicate + iterate scene cap exceeded'
        )
        expectSceneError(
            'search synth\nscene(iterate(i: 65535, mesh("sphere", segments: 256, pos: [i.pos, 0, 0]))).write(o0)',
            /Submitted instanced vertex workload.*exceeds budget/i,
            'iterate vertex workload budget exceeded'
        )
        expectSceneError(
            'search synth\nscene(reflectionProbe: [0, 0, 0], iterate(i: 20000, mesh("sphere", pos: [i.pos, 0, 0]))).write(o0)',
            /7 views/i,
            'iterate multi-view reflection probe vertex workload exceeded'
        )
        const loadedIter = compileSceneDsl('search synth\nscene(iterate(i: 65535, mesh(mesh0, pos: [i.pos, 0, 0]))).write(o0)\nrender(o0)').ir
        assert.throws(
            () => SceneTree.fromIR(loadedIter, new Map([['mesh0', { snapshot: { vertexCount: 5000 } }]])),
            /vertex workload/i,
            'loaded mesh inside iterate enforces vertex workload in SceneTree.fromIR'
        )
        const iterBoxes = Array.from({ length: 129 }, (_, idx) => `mesh("sphere", radius: ${idx + 1}, segments: 3)`)
        expectSceneError(
            `search synth\nscene(iterate(i: 2, group(scale: [-1 + 2 * i.index, 1, 1], ${iterBoxes.join(', ')}))).write(o0)`,
            /batch key count.*256/i,
            'iterate batch key cap exceeded'
        )

        // Static singular / zero scale / division by zero / negative color report field and index path
        expectSceneError(
            'search synth\nscene(iterate(i: 3, mesh("box", scale: [i.index, 1, 1]))).write(o0)',
            /\[0\].*scale.*zero/i,
            'zero scale at [0]'
        )
        expectSceneError(
            'search synth\nscene(iterate(outer: 2, iterate(inner: 2, mesh("box", scale: [outer.index + inner.index, 1, 1])))).write(o0)',
            /\[0,0\].*scale.*zero/i,
            'zero scale at nested [0,0]'
        )
        expectSceneError(
            'search synth\nscene(iterate(outer: 2, iterate(inner: 2, mesh("box", scale: [0.000000000000000000000000000000000000001, 1, 1])))).write(o0)',
            /\[0,0\].*not invertible in float32/i,
            'non-zero float32-non-invertible scale at nested [0,0]'
        )
        expectSceneError(
            'search synth\nscene(group(scale: [1, 0, 1], iterate(i: 2, mesh("box")))).write(o0)',
            /scale.*zero|singular/i,
            'singular static parent group'
        )
        expectSceneError(
            'search synth\nscene(iterate(i: 2, mesh("box", pos: [1 / i.index, 0, 0]))).write(o0)',
            /\[0\].*(?:non-finite|division by zero)/i,
            'division by zero at [0]'
        )
        expectSceneError(
            'search synth\nscene(iterate(i: 2, mesh("box").material(solid(color: [0.5 - i.pos, 0, 0])))).write(o0)',
            /\[1\].*non-negative/i,
            'negative color at [1]'
        )

        // Previous-frame S015 warning still fires inside iterate()
        const prevFrame = compile('search synth\nscene(iterate(i: 2, mesh("plane").material(surface(o2)))).write(o0)\ngradient().write(o2)\nrender(o0)')
        assert.ok(prevFrame.diagnostics.some(d => d.code === 'S015' && d.message.includes('o2')), 'S015 previous-frame read inside iterate()')

        // Scope preservation: scenes inside maybe() branches remain ignored by compileScene()
        const maybeScene = compile('search synth\nseed 3\nmaybe(1) {\n  scene(camera(pos: [0, 0, 5]), mesh("box")).write(o0)\n}\nrender(o0)')
        assert.equal(compileScene(maybeScene), null, 'maybe() branch scenes remain outside compileScene()')
    })

    test('iterate() stability and surface registration', () => {
        assert.equal(FEATURES['scene.instancing'], 'experimental')
        assert.equal(SURFACE.sceneCalls.iterate, 'scene.instancing')
        assert.equal(SURFACE.nodeTypes.iterate, 'scene.instancing')
        assert.equal(SURFACE.grammar.IterateCall, 'scene.instancing')
        assert.equal(SURFACE.grammar.IterateBinder, 'scene.instancing')
        assert.equal(SCENE_CALL_KINDS.iterate, 'node')
    })
})
