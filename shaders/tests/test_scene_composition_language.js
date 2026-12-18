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
import { compileProgramCamera, compileProgramCameraCall, compileScene, SCENE_CALL_KINDS } from '../src/rendering/scene-compiler.js'
import { CAMERA_FIELDS, ProgramCamera } from '../src/scene/camera-contract.js'
import { SceneTree } from '../src/scene/tree.js'
import { collectBindings, evaluateBindings } from '../src/scene/bindings.js'
import { FEATURES, SURFACE } from '../src/stability.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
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
