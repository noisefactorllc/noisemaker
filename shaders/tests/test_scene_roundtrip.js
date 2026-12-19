/**
 * Scene programs must survive parse -> unparse -> parse.
 *
 * unparse() is a public export, and every tool that reads a program back out
 * goes through it: replaceEffect, parameter-override save paths, editors. Scene
 * steps are emitted with `scene: true` and carry their original AST in
 * args._ast, and the unparser had no case for them — so they fell through to
 * the generic path and stringified as `_scene.scene(_ast: [object Object])`,
 * which does not reparse. Object literals had no case either.
 *
 * Run: node shaders/tests/test_scene_roundtrip.js
 */

import assert from 'node:assert'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { compile } from '../src/lang/index.js'
import { lex } from '../src/lang/lexer.js'
import { unparse } from '../src/lang/unparser.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import { stdEnums } from '../src/lang/std_enums.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { CanvasRenderer, isStarterEffect } from '../src/renderer/canvas.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

let passed = 0
let failed = 0

function test(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (err) {
        console.error(`FAIL: ${name}`)
        console.error(err.message)
        failed++
    }
}

// Every program this file round-trips, for the lossless checks at its end.
const cases = []

/** parse -> unparse -> parse -> unparse; the two texts must agree. */
function assertStable(src, label) {
    cases.push({ label, src })
    const once = unparse(compile(src))
    assert.ok(!/\[object Object\]/.test(once), `${label}: unparsed to [object Object]:\n${once}`)
    let twice
    try {
        twice = unparse(compile(once))
    } catch (err) {
        throw new Error(`${label}: unparsed text does not reparse: ${err.message}\n--- emitted ---\n${once}`)
    }
    assert.strictEqual(twice, once, `${label}: round-trip is not stable`)
    return once
}

test('an unparsed scene is emitted one argument per line', () => {
    // A thirty-line scene came back from the demo's parameter round-trip as
    // one line joined with ', '. Block calls (scene, group) now put settings
    // first and every argument on its own line; everything else stays inline.
    const out = assertStable(`search synth
scene(ambient: 0.15, camera(fov: 60, pos: [0, 3, -8]), light(type: "directional", dir: [1, -1, 1]), group(id: "rig", rot: [0, osc(type: oscKind.saw), 0], mesh("sphere", radius: 1.3, pos: [0, 0.7, 0]), mesh("box", size: [1, 1, 1]).material(solid(color: [0.8, 0.2, 0.1]).pbr(metallic: 0.9)))).write(o0)
render(o0)`, 'block layout')
    const lines = out.split('\n')
    const open = lines.indexOf('scene(')
    assert.ok(open >= 0, `scene( opens its own line:\n${out}`)
    assert.deepStrictEqual(lines.slice(open, open + 12), [
        'scene(',
        '  ambient: 0.15,',
        '  camera(fov: 60, pos: [0, 3, -8]),',
        '  light(type: "directional", dir: [1, -1, 1]),',
        '  group(',
        '    id: "rig",',
        '    rot: [0, osc(type: saw, min: 0, max: 1, speed: 1, offset: 0, seed: 1), 0],',
        '    mesh("sphere", radius: 1.3, pos: [0, 0.7, 0]),',
        '    mesh("box", size: [1, 1, 1]).material(solid(color: [0.8, 0.2, 0.1]).pbr(metallic: 0.9))',
        '  )',
        ')',
        '  .write(o0)'
    ], `block layout:\n${out}`)
})

test('a minimal scene round-trips', () => {
    assertStable('search synth\nscene(camera(fov: 60)).write(o0)\nrender(o0)', 'minimal')
})

test('scene settings, lights and meshes round-trip', () => {
    const out = assertStable(`search synth
scene(
  ambient: 0.15,
  background: [0.05, 0.05, 0.1],
  camera(fov: 60, pos: [0, 3, -8], target: [0, 0, 0]),
  light(type: "directional", dir: [1, -1, 1], intensity: 2),
  mesh("sphere", radius: 1.5, pos: [0, 1, 0])
).write(o0)
render(o0)`, 'full scene')
    assert.match(out, /scene\(/, 'emits a scene() call')
    assert.match(out, /camera\(/, 'keeps the camera child')
    assert.match(out, /mesh\("sphere"/, 'keeps the mesh child and its string argument')
})

test('a mesh with a chained material round-trips', () => {
    assertStable(`search synth
scene(
  camera(fov: 60),
  mesh("box").material(solid(color: [0.9, 0.9, 0.95]).pbr(metallic: 0.1, roughness: 0.6))
).write(o0)
render(o0)`, 'material chain')
})

test('osc() inside a scene transform round-trips', () => {
    assertStable(`search synth
scene(
  camera(fov: 60),
  mesh("torus", rot: [0, osc(oscKind.saw, min: 0, max: 360), 0])
).write(o0)
render(o0)`, 'oscillator')
})

// ---------------------------------------------------------------------------
// midi() and audio() are transform values wherever osc() is, so they travel
// the same unparse path. A descriptor that survived compilation but not the
// unparser would be silently dropped by every save-and-reload.
// ---------------------------------------------------------------------------

test('midi() inside a scene transform round-trips', () => {
    const src = `search synth
scene(
  camera(fov: 60),
  mesh("torus", rot: [0, midi(channel: 3, mode: midiMode.gateVelocity, min: 0.25, max: 0.75, sensitivity: 2), 0])
).write(o0)
render(o0)`
    const out = assertStable(src, 'midi transform')
    assert.match(out, /midi\(/, 'keeps the midi() call')
    assert.deepStrictEqual(
        compileScene(compile(out)).nodes[0].transform.rotation[1],
        compileScene(compile(src)).nodes[0].transform.rotation[1],
        'the reparsed midi() descriptor is identical')
})

test('audio() inside a scene transform round-trips', () => {
    const src = `search synth
scene(
  camera(fov: 60),
  light(type: "point", pos: [0, 4, 0], intensity: audio(audioBand.vol, min: 0.25)),
  mesh("box", scale: [audio(audioBand.low, min: 0.5, max: 1), 1, 1])
).write(o0)
render(o0)`
    const out = assertStable(src, 'audio transform')
    assert.match(out, /audio\(/, 'keeps the audio() call')
    assert.deepStrictEqual(
        compileScene(compile(out)),
        compileScene(compile(src)),
        'the reparsed program compiles to the same scene IR')
})

// ---------------------------------------------------------------------------
// volume() carries a VolRef positional, which the unparser emits from the same
// branch as every other surface reference. The reparsed program must compile to
// the same scene IR, not merely to text that parses.
// ---------------------------------------------------------------------------

test('a volume() scene child round-trips and recompiles to the same IR', () => {
    const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
scene(
  camera(fov: 60, pos: [0, 2, -6]),
  light(type: "directional", dir: [1, -1, 1]),
  volume(vol0, threshold: 0.5, pos: [0, 1, 0], scale: [2, 2, 2])
    .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7)),
  mesh("plane", width: 10, height: 10)
).write(o0)
render(o0)`
    const out = assertStable(src, 'volume scene')
    assert.match(out, /volume\(vol0, threshold: 0\.5/, 'keeps the volume reference and its keywords')
    assert.match(out, /\.material\(solid\(/, 'keeps the material chain on the volume')

    // Pinned first, compared second. deepStrictEqual on two compileScene() runs
    // measures the pipeline against itself: a defect that drops volumes from
    // BOTH parses leaves the comparison green and the test blind. These
    // assertions are the external anchor — they name what the source is
    // supposed to produce, so the self-comparison inherits a fixed point.
    const sourceIr = compileScene(compile(src))
    const volumes = sourceIr.nodes.filter(node => node.type === 'volume')
    assert.strictEqual(volumes.length, 1, 'the source compiles to exactly one volume node')
    assert.strictEqual(volumes[0].surface, 'vol0', 'the volume node keeps its vol0 atlas')
    assert.strictEqual(volumes[0].threshold, 0.5, 'the volume node keeps its iso level')
    assert.deepStrictEqual(volumes[0].transform.position, [0, 1, 0], 'the volume node keeps its position')
    assert.deepStrictEqual(volumes[0].transform.scale, [2, 2, 2], 'the volume node keeps its scale')
    assert.strictEqual(typeof volumes[0].material, 'string', 'the volume node references a material')
    assert.deepStrictEqual(
        sourceIr.materials[volumes[0].material].baseColor, [0.9, 0.4, 0.2],
        'the volume material keeps its solid() baseColor')
    assert.strictEqual(
        sourceIr.materials[volumes[0].material].pbr.roughness, 0.7,
        'the volume material keeps its pbr() roughness')

    assert.deepStrictEqual(
        compileScene(compile(out)),
        sourceIr,
        'the reparsed program compiles to the same scene IR')
})

// ---------------------------------------------------------------------------
// mode is a string keyword, so it round-trips through the unparser's string
// branch. It is asserted on its own because it is the one volume keyword whose
// value is drawn from a closed set: a round-trip that dropped it would leave a
// voxel volume compiling back to a smooth one, silently.
// ---------------------------------------------------------------------------

test('volume() mode round-trips and recompiles to the same IR', () => {
    const src = `search synth, synth3d
noise3d().write3d(vol0, geo0)
scene(
  camera(fov: 60, pos: [0, 2, -6]),
  light(type: "directional", dir: [1, -1, 1]),
  volume(vol0, threshold: 0.4, mode: "voxel", pos: [0, 1, 0])
    .material(solid(color: [0.9, 0.4, 0.2]).pbr(roughness: 0.7))
).write(o0)
render(o0)`
    const out = assertStable(src, 'voxel volume scene')
    assert.match(out, /mode: "voxel"/, 'keeps the mode keyword and its value')

    const sourceIr = compileScene(compile(src))
    const volumes = sourceIr.nodes.filter(node => node.type === 'volume')
    assert.strictEqual(volumes.length, 1, 'the source compiles to exactly one volume node')
    assert.strictEqual(volumes[0].mode, 'voxel', 'the volume node keeps its voxel mode')
    assert.strictEqual(volumes[0].threshold, 0.4, 'the volume node keeps its threshold')

    assert.deepStrictEqual(
        compileScene(compile(out)),
        sourceIr,
        'the reparsed program compiles to the same scene IR')
})

test('an object literal in a let binding round-trips', () => {
    assertStable(`search synth
let cfg = {x: 1, y: 2}
scene(camera(fov: 60)).write(o0)
render(o0)`, 'object literal')
})

// ---------------------------------------------------------------------------
// Numbers must be emitted as plain decimals.
//
// formatNumber leaned on String(), which switches to exponent notation outside
// [1e-6, 1e21) — and the number lexer reads only digits[.digits]. A camera
// position of 1e-7 therefore round-tripped into source that does not parse.
// ---------------------------------------------------------------------------

test('tiny and huge numbers round-trip as plain decimals', () => {
    const out = assertStable(
        'search synth\nscene(camera(fov: 60, pos: [0, 0.0000001, 0])).write(o0)\nrender(o0)',
        'tiny number')
    assert.ok(!/[eE][-+]?\d/.test(out), `emitted exponent notation:\n${out}`)
    assert.match(out, /0\.0000001/, 'keeps the tiny value as a decimal')

    const big = assertStable(
        'search synth\nscene(camera(fov: 60, pos: [0, 1000000000000000000000, 0])).write(o0)\nrender(o0)',
        'huge number')
    assert.ok(!/[eE][-+]?\d/.test(big), `emitted exponent notation:\n${big}`)

    const neg = assertStable(
        'search synth\nscene(camera(fov: 60, pos: [0, -0.0000001, 0])).write(o0)\nrender(o0)',
        'negative tiny number')
    assert.ok(!/[eE][-+]?\d/.test(neg), `emitted exponent notation:\n${neg}`)
    assert.match(neg, /-0\.0000001/, 'keeps the sign and the magnitude')
})

test('saving a camera keeps distinct clipping planes and full precision', () => {
    const src = 'search synth\nscene(camera(near: 0.999999999999, far: 1, fov: 42.12345678912345)).write(o0)\nrender(o0)'
    const original = compile(src)
    const camera = compileScene(original).camera
    assert.deepStrictEqual(compileScene(compile(unparse(original))).camera, camera)
})

test('scene errors after a multiline function point to the authored value', () => {
    const src = 'search synth\nlet x = () => (1\n + 2); scene(mesh("bad")).write(o0)'
    assert.throws(() => compileScene(compile(src)), /Unknown mesh type 'bad'.*at line 3 col 19/)
})

test('formatted numbers reparse to the same value', () => {
    for (const literal of ['0.0000001', '1000000000000000000000', '0.000000000123', '1.5', '0', '3.141592653589793', '0.1234567890123']) {
        const src = `search synth\nscene(camera(fov: 60, pos: [0, ${literal}, 0])).write(o0)\nrender(o0)`
        const out = unparse(compile(src))
        const emitted = /pos: \[0, ([^,\]]+),/.exec(out)
        assert.ok(emitted, `no pos vector in:\n${out}`)
        assert.match(emitted[1], /^-?\d+(\.\d+)?$/,
            `${literal} emitted as '${emitted[1]}', which the number lexer cannot read`)
        assert.strictEqual(parseFloat(emitted[1]), parseFloat(literal),
            `${literal} reparses to a different value (${emitted[1]})`)
    }
})

test('a negative zero literal keeps its sign through the round-trip', () => {
    // The camera must not sit on its default target, so z moves it back.
    const src = 'search synth\nscene(camera(fov: 60, pos: [-0, 0, 5])).write(o0)\nrender(o0)'
    const out = assertStable(src, 'negative zero')
    const emitted = /pos: \[([^,\]]+),/.exec(out)
    assert.ok(emitted, `no pos vector in:\n${out}`)
    assert.ok(Object.is(parseFloat(emitted[1]), -0), `negative zero became '${emitted[1]}':\n${out}`)
    assert.ok(Object.is(compileScene(compile(src)).camera.position[0], -0), 'the source pins negative zero')
    assert.ok(Object.is(compileScene(compile(out)).camera.position[0], -0),
        'the reparsed camera position keeps negative zero')
})

test('scene numbers keep full precision through compile, unparse, compile', () => {
    const src = `search synth
scene(
  camera(fov: 60, pos: [Math.PI, 0.1234567890123, 0]),
  group(id: "rig", rot: [0, Math.PI, 0], mesh("box"))
).write(o0)
render(o0)`
    const out = assertStable(src, 'precise scene numbers')
    assert.ok(out.includes('3.141592653589793'), `Math.PI lost precision:\n${out}`)
    assert.ok(out.includes('0.1234567890123'), `17-digit literal lost precision:\n${out}`)

    const sourceIr = compileScene(compile(src))
    assert.strictEqual(sourceIr.camera.position[0], Math.PI, 'the source pins Math.PI')
    assert.deepStrictEqual(
        compileScene(compile(out)),
        sourceIr,
        'the reparsed program compiles to the same scene IR')
})

// ---------------------------------------------------------------------------
// Every AST node the parser can put inside a scene arg must have an emitter.
//
// The default case returned '' — so `intensity: audio(...)` unparsed to
// `intensity: )`, corrupting the user's source with no diagnostic at all.
// ---------------------------------------------------------------------------

test('audio() inside a scene argument round-trips', () => {
    const out = assertStable(`search synth
scene(
  camera(fov: 60),
  light(type: "directional", intensity: audio(audioBand.low))
).write(o0)
render(o0)`, 'audio binding')
    assert.match(out, /audio\(/, 'keeps the audio() call')
})

test('midi() inside a scene argument round-trips', () => {
    const out = assertStable(`search synth
scene(
  camera(fov: 60),
  light(type: "point", intensity: midi(1))
).write(o0)
render(o0)`, 'midi binding')
    assert.match(out, /midi\(/, 'keeps the midi() call')
})

test('selected midi() identity inside a scene argument round-trips', () => {
    const out = assertStable(`search synth
scene(
  camera(fov: 60),
  light(type: "point", intensity: midi(name: "Launch Control XL", id: "port-2", channel: 1))
).write(o0)
render(o0)`, 'selected midi binding')
    assert.match(out, /name: "Launch Control XL"/, 'keeps the readable MIDI device name')
    assert.match(out, /id: "port-2"/, 'keeps the exact MIDI device id')
})

test('an unhandled scene node type fails loudly instead of deleting itself', () => {
    const result = compile('search synth\nscene(camera(fov: 60)).write(o0)\nrender(o0)')
    const step = result.plans[0].chain.find(s => s.op === '_scene.scene')
    assert.ok(step, 'expected a _scene.scene step')
    step.args._ast.kwargs = { ambient: { type: 'NoSuchNodeType', value: 1 } }
    assert.throws(() => unparse(result), /NoSuchNodeType/,
        'expected a descriptive unparse error naming the node type')
})

// ---------------------------------------------------------------------------
// let bindings survive into scene arguments.
//
// substitute() tags the inlined value with _varRef so the unparser can put the
// name back; formatSceneAst ignored the tag and inlined the literal, silently
// dissolving the binding the user wrote.
// ---------------------------------------------------------------------------

test('a let binding used in a scene argument is preserved by name', () => {
    const out = assertStable(
        'search synth\nlet f = 60\nscene(camera(fov: f)).write(o0)\nrender(o0)',
        'let binding')
    assert.match(out, /fov: f\b/, `expected the binding name to survive:\n${out}`)
})

// ---------------------------------------------------------------------------
// Strings are stored raw by the lexer, so they must be emitted raw.
//
// JSON.stringify re-escaped what was never decoded, doubling every backslash
// on each pass through the unparser.
// ---------------------------------------------------------------------------

test('backslashes in strings do not grow across round-trips', () => {
    const src = 'search synth\nscene(camera(fov: 60), mesh("a\\\\b")).write(o0)\nrender(o0)'
    const once = unparse(compile(src))
    const twice = unparse(compile(once))
    const thrice = unparse(compile(twice))
    assert.strictEqual(twice, once, `first round-trip changed the string:\n${once}\n---\n${twice}`)
    assert.strictEqual(thrice, twice, `second round-trip changed the string:\n${twice}\n---\n${thrice}`)
    assert.match(once, /mesh\("a\\\\b"\)/, `expected the original escape to be preserved:\n${once}`)
})

// ---------------------------------------------------------------------------
// let bindings must be emittable too.
//
// Preserving a binding by name (above) is only worth anything if the binding
// line itself reparses. formatLetExpr had no ArrayLiteral case, so an array
// binding emitted `let p = [object Object]`, and its Number case used String(),
// carrying the same exponent-notation defect as formatNumber.
// ---------------------------------------------------------------------------

test('an array let binding used by a scene round-trips', () => {
    const out = assertStable(
        'search synth\nlet p = [0, 1, 0]\nscene(camera(fov: 60, pos: p)).write(o0)\nrender(o0)',
        'array binding')
    assert.match(out, /let p = \[0, 1, 0\]/, `expected the array binding to survive:\n${out}`)
    assert.match(out, /pos: p\b/, `expected the binding name to survive:\n${out}`)
})

test('a tiny number let binding round-trips as a plain decimal', () => {
    const out = assertStable(
        'search synth\nlet t = 0.0000001\nscene(camera(fov: 60, near: t)).write(o0)\nrender(o0)',
        'tiny binding')
    assert.ok(!/[eE][-+]?\d/.test(out), `emitted exponent notation:\n${out}`)
})

test('scene input selectors survive the first round-trip and compile', () => {
    const src = `search synth
scene(mesh("box", pos: [midi(channel: 1, mode: midiMode.cc, cc: 74), midi(zone: midiZone.upper, members: 4, mode: midiMode.nrpn, nrpn: 1234), audio(band: audioBand.low, channel: 2, name: "Interface", id: "right")])).write(o0)
render(o0)`
    const out = assertStable(src, 'scene selectors')
    for (const text of ['cc: 74', 'zone: upper', 'members: 4', 'nrpn: 1234', 'channel: 2', 'name: "Interface"', 'id: "right"']) {
        assert.ok(out.includes(text), `selector ${text} was lost`)
    }
    const original = compileScene(compile(src))
    const position = original.nodes.find(node => node.type === 'mesh').transform.position
    assert.strictEqual(position[0].cc, 74)
    assert.strictEqual(position[1].zone, 1)
    assert.strictEqual(position[1].members, 4)
    assert.strictEqual(position[1].nrpn, 1234)
    assert.strictEqual(position[2].channel, 2)
    assert.strictEqual(position[2].id, 'right')
    assert.deepStrictEqual(compileScene(compile(out)), original)
})

// ---------------------------------------------------------------------------
// Lossless round trips (scene-preview design, Section 9, case 5).
//
// A scene program round-trips losslessly when parse and unparse give the
// same IR, every comment survives, and a second unparse gives the same text:
// the text reaches a fixed point after one normalization. The normalizations
// that stay are settings before children inside scene() and group(), and
// osc() written with its defaults.
//
// The effects these programs name are registered first, as the renderer
// registers them, so that each program compiles in full. The checks above ran
// before that, as they always have.

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SCENE_FIXTURES = [
    ...fs.readdirSync(path.join(root, 'demo/shaders/scenes')).filter(name => name.endsWith('.dsl')).sort()
        .map(name => `demo/shaders/scenes/${name}`),
    // Case 2's programs.
    'shaders/tests/fixtures/camera/shared-camera.dsl',
    'shaders/tests/fixtures/camera/shared-camera-ortho.dsl',
]

const renderer = new CanvasRenderer({ basePath: pathToFileURL(path.join(root, 'shaders')).href })
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/manifest.json'), 'utf8'))
const starters = []
for (const id of Object.keys(manifest).sort()) {
    const [namespace, name] = id.split('/')
    const effect = await renderer.loadEffectDefinition(namespace, name)
    const choices = renderer.registerEffectWithRuntime(effect)
    if (choices) await mergeIntoEnums(choices)
    if (manifest[id].starter || isStarterEffect(effect)) starters.push(name, `${namespace}.${name}`)
}
await mergeIntoEnums(stdEnums)
registerStarterOps(starters)

const commentsOf = text => lex(text).filter(token => token.type === 'COMMENT').map(token => token.lexeme.trim())
// The IR without what records only how the text was written: source
// positions, and the raw keyword syntax that the unparser normalizes (a
// default value omitted, read(o1) written as o1).
const irOf = text => JSON.stringify(compile(text), (key, value) => {
    if (['line', 'col', 'loc', 'position', 'rawKwargs'].includes(key)) return undefined
    // Only normalize the matching descriptor's namespace, retaining its member.
    const namespace = { oscType: 'oscKind', mode: 'midiMode', zone: 'midiZone', band: 'audioBand' }[key]
    if (value?.type === 'Member' && value.path.length === 2 && value.path[0] === namespace) {
        return { type: 'Ident', name: value.path[1] }
    }
    return value
})

/** The lossless round trip of one program. Returns its first unparse. */
function assertLossless(src, label) {
    const errors = (compile(src).diagnostics ?? []).filter(diagnostic => diagnostic.severity === 'error')
    assert.deepStrictEqual(errors.map(error => error.message), [], `${label}: the program must compile`)
    const once = unparse(compile(src))
    assert.strictEqual(irOf(once), irOf(src), `${label}: the IR changed`)
    const kept = commentsOf(once)
    const lost = commentsOf(src).filter(comment => !kept.includes(comment))
    assert.deepStrictEqual(lost, [], `${label}: comments were lost`)
    assert.strictEqual(kept.length, commentsOf(src).length, `${label}: a comment was written twice`)
    assert.strictEqual(unparse(compile(once)), once, `${label}: a second unparse changed the text`)
    return once
}

for (const file of SCENE_FIXTURES) {
    test(`the scene fixture ${file} round-trips losslessly`, () => {
        assertLossless(fs.readFileSync(path.join(root, file), 'utf8'), file)
    })
}

test('every program of this file round-trips losslessly', () => {
    assert.ok(cases.length >= 20, 'the programs above were recorded')
    const failures = []
    for (const { label, src } of cases) {
        try { assertLossless(src, label) } catch (error) { failures.push(error.message.split('\n')[0]) }
    }
    assert.deepStrictEqual(failures, [])
})

test('comments inside scene() survive, each with what it was written before', () => {
    const src = `// A header comment
search synth, filter

// before the scene statement
scene(
  // before a setting
  ambient: 0.15,
  background: [
    // inside an array
    0.05, 0.05, 0.1
  ],
  camera(
    // inside the camera
    fov: 60, pos: [0, 3, 8], target: [0, 0, 0]
  ),
  // before a group
  group(id: "rig",
    // before a child of the group
    mesh("sphere", radius: 1.5, pos: [0, 1, 0])
      // before the material
      .material(solid(color: [0.9, 0.9, 0.95]))
    // at the end of the group
  ),
  mesh("box", size: [1, 1, 1]), // after a child
  // at the end of the scene
).write(o0)

// before render
render(o0)
// at the end of the program`
    const out = assertLossless(src, 'every comment position')
    const lines = out.split('\n')
    const after = (comment) => lines[lines.findIndex(line => line.trim() === comment) + 1].trim()
    assert.strictEqual(lines[0], '// A header comment')
    assert.strictEqual(after('// A header comment'), 'search synth, filter')
    assert.strictEqual(after('// before a setting'), 'ambient: 0.15,')
    assert.strictEqual(after('// inside an array'), '0.05,')
    assert.strictEqual(after('// inside the camera'), 'fov: 60,')
    assert.strictEqual(after('// before a group'), 'group(')
    assert.strictEqual(after('// before a child of the group'), 'mesh("sphere", radius: 1.5, pos: [0, 1, 0])')
    assert.strictEqual(after('// before the material'), '.material(solid(color: [0.9, 0.9, 0.95]))')
    assert.strictEqual(after('// at the end of the group'), '),')
    assert.strictEqual(after('// at the end of the scene'), ')')
    assert.strictEqual(after('// before render'), 'render(o0)')
    assert.strictEqual(lines[lines.length - 1], '// at the end of the program')
    // A comment after a comma is written before the argument that follows it,
    // here the end of the scene; it stays there on the next pass.
    assert.strictEqual(after('// after a child'), '// at the end of the scene')
})

test('a comment moves with its argument when settings are put before children', () => {
    const src = `search synth
scene(
  // the box
  mesh("box"),
  // the setting
  ambient: 0.2,
  group(
    // the spin
    rot: [0, osc(), 0],
    mesh("sphere")
  )
).write(o0)
render(o0)`
    const out = assertLossless(src, 'settings before children')
    const lines = out.split('\n').map(line => line.trim())
    assert.deepStrictEqual(lines.slice(lines.indexOf('scene(') + 1, lines.indexOf('scene(') + 5),
        ['// the setting', 'ambient: 0.2,', '// the box', 'mesh("box"),'])
    // osc() is written with its defaults, and the comment before it stays.
    const spin = lines.indexOf('// the spin')
    assert.ok(spin > 0 && /^rot: \[0, osc\(type: sine, min: 0, max: 1, speed: 1, offset: 0, seed: 1\), 0\],$/.test(lines[spin + 1]),
        `the spin and its comment:\n${out}`)
})

test('comments inside osc(), midi() and audio() in a scene survive', () => {
    const src = `search synth
scene(
  camera(fov: 60, pos: [0, 0, 5]),
  group(
    rot: [0, osc(
      // a slow turn
      type: oscKind.saw,
      // once a loop
      speed: 1
      // and nothing else
    ), 0],
    mesh("sphere", pos: [midi(
      // the first channel
      channel: 1
    ), audio(
      // the low band
      band: audioBand.low
      // at the end of the audio
    ), 0])
  )
).write(o0)
render(o0)`
    const out = assertLossless(src, 'value node comments')
    const lines = out.split('\n').map(line => line.trim())
    const after = comment => lines[lines.indexOf(comment) + 1]
    assert.strictEqual(after('// a slow turn'), 'type: saw,')
    assert.strictEqual(after('// once a loop'), 'speed: 1,')
    assert.strictEqual(after('// and nothing else'), '),')
    assert.strictEqual(after('// the first channel'), 'channel: 1,')
    assert.strictEqual(after('// the low band'), 'band: low,')
    assert.strictEqual(after('// at the end of the audio'), '),')
})

test('a scene in a part or a structured plan keeps its comments', () => {
    const scene = `scene(
  // the camera
  camera(fov: 60, pos: [0, 0, 5]),
  mesh("box", size: [1, 1, 1])
  // at the end of the scene
)`
    for (const [label, src] of [
        ['a part whose head is the scene', `search synth, filter\npart p {\n  ${scene}.write(o0)\n}\nrender(o0)`],
        ['a scene that uses a part', `search synth, filter\npart p {\n  .bloom()\n}\n${scene}.use(p).write(o0)\nrender(o0)`],
        ['a scene with a maybe tail', `search synth, filter\n${scene}.maybe(0.5) {\n  .bloom()\n}.write(o0)\nrender(o0)`],
        ['a scene in an if block', `search synth\nif (true) {\n  ${scene}.write(o0)\n}\nrender(o0)`],
    ]) {
        const out = assertLossless(src, label)
        const lines = out.split('\n').map(line => line.trim())
        assert.strictEqual(lines[lines.indexOf('// the camera') + 1], 'camera(fov: 60, pos: [0, 0, 5]),', `${label}:\n${out}`)
        assert.strictEqual(lines[lines.indexOf('// at the end of the scene') + 1], ')', `${label}:\n${out}`)
    }
})

test('the review\'s reproductions keep their comments', () => {
    // Each program lost its one comment on the first unparse.
    const node = value => `search synth\nscene(\n  mesh("sphere", pos: [${value}, 0, 0])\n).write(o0)\nrender(o0)`
    for (const [label, src] of [
        ['an osc() field comment', node('osc(\n  // its speed\n  speed: 1)')],
        ['an empty osc() closing comment', node('osc(\n  // nothing set\n)')],
        ['a midi() field comment', node('midi(\n  // its channel\n  channel: 1)')],
        ['an audio() argument comment', node('audio(\n  // its band\n  audioBand.low)')],
        ['a scene in a part that use() places', `search synth
part globe {
  scene(
    // retain comment in part scene
    mesh("sphere")).write(o0)
}
use(globe)
render(o0)`],
    ]) {
        assertLossless(src, label)
    }
})

test('a scene without comments keeps its layout', () => {
    // Comments are what lay a call out one argument per line; without them
    // every call but scene() and group() stays on one line, as before.
    const out = assertLossless(`search synth
scene(camera(fov: 60, pos: [0, 0, 5]), mesh("box", size: [1, 1, 1])).write(o0)
render(o0)`, 'no comments')
    assert.ok(out.includes('\n  camera(fov: 60, pos: [0, 0, 5]),\n  mesh("box", size: [1, 1, 1])\n'), out)
})

test('scene() and let Object strings with quotes, newlines, and escapes round-trip', () => {
    const cases = [
        [
            'scene mesh id and audio name/id with embedded double quotes',
            `search synth
scene(
  mesh("sphere", id: 'hero "1"', pos: [0, 0, 0], rot: [audio(audioBand.low, name: 'Mic "A"', id: 'dev "1"', channel: 1), 0, 0])
).write(o0)
render(o0)`
        ],
        [
            'scene mesh id with triple-quoted multiline string',
            `search synth
scene(
  mesh("sphere", id: """line1
line2""")
).write(o0)
render(o0)`
        ],
        [
            'scene mesh id with escaped quote and backslash',
            `search synth
scene(
  mesh("sphere", id: "hero \\"1\\" \\\\ path")
).write(o0)
render(o0)`
        ],
        [
            'let Object literal with embedded quotes, multiline, and escaped strings',
            `search synth
let meta = { title: 'hero "1"', note: """line1
line2""", escaped: "a \\"b\\"" }
scene(
  mesh("sphere", id: 'item "2"')
).write(o0)
render(o0)`
        ],
    ]
    for (const [label, src] of cases) {
        const compiled1 = compile(src)
        assert.deepStrictEqual(compiled1.diagnostics, [], `${label}: initial compile diagnostics`)
        const out1 = unparse(compiled1)
        const compiled2 = compile(out1)
        assert.deepStrictEqual(compiled2.diagnostics, [], `${label}: reparse diagnostics\n${out1}`)
        const out2 = unparse(compiled2)
        assert.strictEqual(out2, out1, `${label}: second unparse must be idempotent\n--- first ---\n${out1}\n--- second ---\n${out2}`)
    }

    // Verify the exact decoded/raw AST string values survive compile -> unparse -> compile.
    const quotedDsl = `search synth
let meta = { title: 'hero "1"', note: """line1
line2""", escaped: "a \\"b\\"" }
scene(
  mesh("sphere", id: 'hero "1"', rot: [audio(audioBand.low, name: 'Mic "A"', id: 'dev "1"', channel: 1), 0, 0])
).write(o0)
render(o0)`
    const c1 = compile(quotedDsl)
    const c2 = compile(unparse(c1))
    assert.deepStrictEqual(c2.diagnostics, [])
    const objProps1 = c1.vars[0].expr.properties
    const objProps2 = c2.vars[0].expr.properties
    assert.strictEqual(objProps2.title.value, objProps1.title.value)
    assert.strictEqual(objProps2.note.value, objProps1.note.value)
    assert.strictEqual(objProps2.escaped.value, objProps1.escaped.value)
    const mesh1 = c1.plans[0].chain[0].args._ast.args[0]
    const mesh2 = c2.plans[0].chain[0].args._ast.args[0]
    assert.strictEqual(mesh2.kwargs.id.value, mesh1.kwargs.id.value)
    assert.strictEqual(mesh2.kwargs.rot.elements[0].name.value, mesh1.kwargs.rot.elements[0].name.value)
    assert.strictEqual(mesh2.kwargs.rot.elements[0].id.value, mesh1.kwargs.rot.elements[0].id.value)
})

test('unparse tolerates non-array scene AST args, elements, chain, and comment fields', () => {
    const c1 = compile('search synth\nscene(mesh("box")).write(o0)')
    c1.plans[0].chain[0].args._ast.args = 123
    assert.match(unparse(c1), /scene\(\)/)

    const c2 = compile('search synth\nscene(mesh("box")).write(o0)')
    c2.plans[0].chain[0].args._ast.args[0].commentsBefore = 42
    c2.plans[0].chain[0].args._ast.commentsAtEnd = { length: 1 }
    assert.match(unparse(c2), /mesh\("box"\)/)

    const c3 = compile('search synth\nscene(mesh("box")).write(o0)')
    c3.plans[0].chain[0].args._ast.args[0] = { type: 'ArrayLiteral', elements: 123 }
    assert.match(unparse(c3), /\[\]/)

    const c4 = compile('search synth\nscene(mesh("box")).write(o0)')
    c4.plans[0].chain[0].args._ast.args[0] = { type: 'Chain', chain: 123 }
    assert.match(unparse(c4), /scene\(/)
})

console.log(`\nScene round-trip: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
