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
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { FEATURES, SURFACE } from '../src/stability.js'
import { groupGlobalsByCategory } from '../src/runtime/effect.js'
import { readEffectDefinition } from '../../scripts/lib/portable-catalog.mjs'

registerOp('synth3d.noise3d', { name: 'noise3d', args: [] })
registerOp('synth.gradient', { name: 'gradient', args: [] })
registerStarterOps(['noise3d', 'synth3d.noise3d', 'gradient', 'synth.gradient'])

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '../..')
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
