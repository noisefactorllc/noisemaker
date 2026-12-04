/**
 * The program camera in the language.
 *
 * - A program declares one camera: the scene's camera() node, or in a program
 *   with no scene a camera(…) statement, with the keywords pos, target, up,
 *   fov, height, near and far. A second declaration, in any combination, is a
 *   compile error where it is written; a program with none has the default.
 * - Literal values follow the Rule column, and a pos equal to its target is a
 *   compile error with its location.
 * - fov, height, near and far take osc(), midi() and audio(); pos, target and
 *   up take them per component. A bound field selects within its range by the
 *   effect parameters' rule.
 * - The renderer takes the compiled camera as renderer.camera and evaluates
 *   its bound fields for each requested time, checking the whole camera
 *   before any work of the frame: a refused request does nothing and reports.
 *   A host write takes effect on the next frame.
 * - The statement and the node, with bindings, round-trip.
 * - The program camera is expressible in a version 2 Portable package.
 */

import { compile, unparse } from '../src/lang/index.js'
import { compileProgramCamera, compileScene } from '../src/rendering/scene-compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import { ProgramCamera, CAMERA_FIELDS } from '../src/scene/camera-contract.js'
import { Pipeline } from '../src/runtime/pipeline.js'
import { MidiState } from '../src/runtime/external-input.js'
import { normalizePortableDefinition } from '../src/portable/definition.js'
import { PORTABLE_FORMAT, PORTABLE_VERSION } from '../src/portable/grammar.js'
import { registerOp } from '../src/lang/ops.js'
import { registerStarterOps } from '../src/lang/validator.js'
import { bindingOf } from '../src/lang/seeding.js'
import { registerEffect } from '../src/runtime/registry.js'
import { ProgramState } from '../../demo/shaders/lib/program-state.js'

// The real synth/solid, as the demo registers it, for programs that draw.
{
    const exported = (await import('../effects/synth/solid/definition.js')).default
    const instance = typeof exported === 'function' ? new exported() : exported
    for (const key of [instance.func, `synth.${instance.func}`, 'synth/solid']) registerEffect(key, instance)
    registerOp(`synth.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([arg, spec]) => ({ name: arg, ...spec }))
    })
    registerStarterOps([`synth.${instance.func}`])
}

globalThis.requestAnimationFrame ??= () => 1
const consoleError = console.error
console.error = () => {}

let passed = 0
let failed = 0
async function test(name, fn) {
    try {
        await fn()
        console.log(`PASS: ${name}`)
        passed++
    } catch (error) {
        console.log(`FAIL: ${name}`)
        consoleError(error.stack || error.message)
        failed++
    }
}
function assert(condition, message) {
    if (!condition) throw new Error(message || 'Assertion failed')
}
function assertEqual(actual, expected, message) {
    const a = JSON.stringify(actual), e = JSON.stringify(expected)
    if (a !== e) throw new Error(`${message}: expected ${e}, got ${a}`)
}
function assertClose(actual, expected, message, tolerance = 1e-6) {
    const a = [].concat(actual), e = [].concat(expected)
    assert(a.length === e.length && a.every((v, i) => Math.abs(v - e[i]) <= tolerance),
        `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

const H = 'search synth\n'
const strip = (v) => JSON.parse(JSON.stringify(v, (k, x) => (k === '_ast' || k === 'loc' ? undefined : x)))
const errors = (result) => result.diagnostics.filter(d => d.severity === 'error')
function cameraOf(src) {
    const result = compile(src)
    assertEqual(errors(result).map(d => d.message), [], `no compile errors for ${JSON.stringify(src)}`)
    return compileProgramCamera(result)
}
function compileError(src) {
    try {
        compileProgramCamera(compile(src))
    } catch (error) {
        return error
    }
    return null
}

// A renderer with the program camera's state and a real Pipeline for binding
// evaluation, and nothing that needs a GPU: render() and renderCubemap() are
// counted instead of drawn.
function bareRenderer() {
    const pipeline = new Pipeline(null, null)
    pipeline.renders = 0
    pipeline.lastPassCount = 1
    pipeline.render = () => { pipeline.renders++ }
    pipeline.shouldDeferRender = () => false
    pipeline.renderCubemap = async () => ['faces']
    const renderer = Object.create(CanvasRenderer.prototype)
    const reported = []
    Object.assign(renderer, {
        _camera: new ProgramCamera(), _programCamera: null, _cameraLiteralPending: null,
        _cameraRefusing: false, _cubemapExportActive: false,
        _pipeline: pipeline, _isScene: false, _isContextLost: false, _frameCount: 0,
        _onError: (error) => reported.push(error), _onFrame: null, _isRunning: true,
        _loopStartTime: 0, _loopDuration: 1, _deferredFrameCount: 0, _fpsFrameCount: 0, _fpsLastUpdateTime: 0,
        _frameTimeBufferSize: 8, _frameTimeBuffer: new Float32Array(8), _frameTimeIndex: 0, _frameTimeCount: 0,
        _sceneRenderPending: null, _boundRenderLoop: () => {}
    })
    return { renderer, pipeline, reported }
}

// ---------------------------------------------------------------------------
// The language

await test('the camera statement and the scene node take every keyword, up among them', async () => {
    const statement = cameraOf(`${H}camera(pos: [0, 1, 6], target: [0, 0, 1], up: [1, 0, 0], fov: 45, height: 3, near: 0.5, far: 200)`)
    assertEqual(statement.source, 'statement', 'the statement declares the camera')
    assertEqual(statement.fields, { pos: [0, 1, 6], target: [0, 0, 1], up: [1, 0, 0], fov: 45, height: 3, near: 0.5, far: 200 }, 'statement fields')
    const node = cameraOf(`${H}scene(camera(pos: vec3(0, 1, 6), target: [0, 0, 1], up: vec3(1, 0, 0), fov: 45, height: 3, near: 0.5, far: 200), mesh("box")).write(o0)`)
    assertEqual(node.source, 'scene', 'the scene node declares the camera')
    assertEqual(node.fields, statement.fields, 'the node takes the same fields, vec3() or arrays')
    const ir = compileScene(compile(`${H}scene(camera(up: [1, 0, 0], height: 3), mesh("box")).write(o0)`))
    assertEqual([ir.camera.up, ir.camera.height], [[1, 0, 0], 3], 'the scene IR carries a written up and height')
})

await test('a program with no camera has the default; a scene camera keeps its IR', async () => {
    const none = cameraOf(`${H}let x = 1`)
    assertEqual(none.source, 'default', 'no declaration')
    assertEqual(none.fields, { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2, near: 0.1, far: 1000 }, 'the default camera')
    const ir = compileScene(compile(`${H}scene(camera(fov: 52, pos: [0, 3.2, 8.5], target: [0, 0.6, 0]), mesh("box")).write(o0)`))
    assertEqual(ir.camera, { fov: 52, near: 0.1, far: 1000, position: [0, 3.2, 8.5], target: [0, 0.6, 0] }, 'an existing scene camera IR is unchanged')
})

await test('a second declaration, in any combination, is a compile error where it is written', async () => {
    const cases = [
        ['two statements', `${H}camera(fov: 30)\ncamera(fov: 40)`, 3, 1],
        ['statement, then scene node', `${H}camera(fov: 30)\nscene(camera(fov: 40), mesh("box")).write(o0)`, 3, 7],
        ['scene node, then statement', `${H}scene(camera(fov: 40), mesh("box")).write(o0)\ncamera(fov: 30)`, 3, 1],
        ['two scene nodes', `${H}scene(camera(fov: 40), camera(fov: 50), mesh("box")).write(o0)`, 2, 24]
    ]
    for (const [label, src, line, column] of cases) {
        const found = errors(compile(src)).filter(d => /one camera/.test(d.message))
        assertEqual(found.length, 1, `${label}: one error`)
        const at = found[0].location ?? found[0].loc
        assertEqual([at.line, at.column ?? at.col], [line, column], `${label}: at the second declaration`)
    }
    const misplaced = errors(compile(`${H}camera(fov: 30)\nscene(mesh("box")).write(o0)`))
    assert(misplaced.some(d => /declares its camera inside scene/.test(d.message)), 'a statement in a scene program is refused')
    const nested = errors(compile(`${H}if (true) {\n  camera(fov: 30)\n}`))
    assert(nested.some(d => /program statement/.test(d.message)), 'a camera() inside a block is refused')
})

await test('literal values follow the Rule column, and pos equal to target is an error with its location', async () => {
    const refusals = [
        [`${H}camera(pos: [1, 2, 3], target: [1, 2, 3])`, /pos must not equal its target/, 2, 13],
        [`${H}camera(pos: [0, 0, 0])`, /pos must not equal its target/, 2, 13],
        [`${H}scene(camera(target: [0, 0, 5]), mesh("box")).write(o0)`, /pos must not equal its target/, 2, 22],
        [`${H}camera(fov: 0)`, /fov must be between 0 and 179/],
        [`${H}camera(fov: 180)`, /fov must be between 0 and 179/],
        [`${H}camera(height: 0)`, /height must be greater than zero/],
        [`${H}camera(near: 0)`, /near must be greater than zero/],
        [`${H}camera(near: 5000)`, /far must be greater than near/],
        [`${H}camera(near: 2, far: 1)`, /far must be greater than near/],
        [`${H}camera(pos: [0, 1])`, /pos must contain exactly 3 values/],
        [`${H}camera(fov: 60, wobble: 1)`, /wobble/]
    ]
    for (const [src, pattern, line, column] of refusals) {
        const error = compileError(src)
        assert(error && pattern.test(error.message), `${JSON.stringify(src)} refused with ${pattern}, got ${error?.message}`)
        if (line !== undefined) assert(error.message.includes(`line ${line} col ${column}`), `located at ${line}:${column}: ${error.message}`)
    }
    for (const src of [`${H}camera(fov: 179, height: 0.01, near: 0.0001, far: 0.0002)`, `${H}camera(pos: [200, 0, 0], far: 20000)`]) {
        assert(compileError(src) === null, `a literal outside a binding range but inside the rules compiles: ${src}`)
    }
    assert(compileError(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0))`) === null,
        'a bound pos is checked when it is evaluated, not at compile time')
})

// ---------------------------------------------------------------------------
// Bindings and the runtime

await test('a bound field selects within its range by the effect parameters\' rule', async () => {
    const { renderer } = bareRenderer()
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 5), fov: osc(type: oscKind.saw), up: vec3(0, osc(type: oscKind.saw), 0.5))`))
    for (const t of [0.25, 0.5, 0.75]) {
        assert(renderer._preflightCamera(t) === null, `valid at ${t}`)
        assertClose(renderer.camera.pos[0], -100 + t * 200, `pos x sweeps ±100 world units at ${t}`)
        assertClose(renderer.camera.fov, 1 + t * 178, `fov sweeps 1 to 179 degrees at ${t}`)
        assertClose(renderer.camera.up[1], -1 + t * 2, `up y sweeps ±1 at ${t}`)
        assertClose([renderer.camera.pos[2], renderer.camera.up[2]], [5, 0.5], `literal components stay at ${t}`)
    }
    const { renderer: midi } = bareRenderer()
    const state = new MidiState()
    midi._pipeline.setMidiState(state)
    midi._commitProgramCamera(cameraOf(`${H}camera(near: midi(channel: 1), far: 20000)`))
    assert(midi._preflightCamera(0.3) === null, 'MIDI-bound near is valid')
    assertClose(midi.camera.near, CAMERA_FIELDS.near.range[0], 'absent MIDI selects the bottom of the near range')
})

await test('the compiled camera becomes renderer.camera, and a program with none takes the default', async () => {
    const { renderer } = bareRenderer()
    renderer.camera = { fov: 33 }
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: [0, 2, 9], fov: 40)`))
    assertEqual([renderer.camera.pos, renderer.camera.fov], [[0, 2, 9], 40], 'the statement camera is the renderer camera')
    renderer._commitProgramCamera(cameraOf(`${H}let x = 1`))
    assertEqual([renderer.camera.pos, renderer.camera.fov], [[0, 0, 5], 60], 'a program with no camera takes the default')
})

await test('a host write takes effect on the next frame; a bound field resumes after it', async () => {
    const { renderer, pipeline } = bareRenderer()
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 5), fov: 50)`))
    await renderer.render(0.25)
    assertClose(renderer.camera.pos[0], -50, 'bound pos at 0.25')
    renderer.camera.pos = [10, 0, 5]
    renderer.camera.fov = 30
    await renderer.render(0.75)
    assertEqual([renderer.camera.pos, renderer.camera.fov], [[10, 0, 5], 30], 'the host write is the next frame\'s camera')
    await renderer.render(0.75)
    assertClose(renderer.camera.pos[0], 50, 'the binding resumes after that frame')
    assertEqual(renderer.camera.fov, 30, 'a literal field the host wrote stays')
    assertEqual(pipeline.renders, 3, 'three frames drawn')
})

await test('an invalid evaluated camera refuses the request before any work, on every explicit render', async () => {
    const { renderer, pipeline, reported } = bareRenderer()
    // pos x sweeps ±100 and meets the literal target at t = 0.5.
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0], fov: 50)`))
    await renderer.render(0.25)
    const before = renderer.camera.toJSON()
    await renderer.render(0.5)
    await renderer.render(0.5)
    assertEqual(reported.map(e => e.code), ['ERR_CAMERA_REFUSED', 'ERR_CAMERA_REFUSED'], 'each refused render reports')
    assertEqual([pipeline.renders, renderer._frameCount], [1, 1], 'a refused render draws and counts nothing')
    assertEqual(renderer.camera.toJSON(), before, 'the camera keeps its last valid value')
    await renderer.render(0.75)
    assertEqual([pipeline.renders, renderer._frameCount], [2, 2], 'the next valid request draws')
    assertClose(renderer.camera.pos[0], 50, 'and commits its camera')
})

await test('near and far crossing under bindings is refused, and a cold invalid start keeps the default', async () => {
    const { renderer, reported } = bareRenderer()
    renderer._pipeline.lastTime = 0.9
    renderer._commitProgramCamera(cameraOf(`${H}camera(near: osc(type: oscKind.saw), far: 5000, fov: 50)`))
    assertEqual([renderer.camera.fov, renderer.camera.near], [60, 0.1], 'refused at the last time: the camera keeps the default camera, literals wait')
    await renderer.render(0.75)
    assertEqual(reported.length, 1, 'near 7500 past far 5000 is refused')
    await renderer.render(0.25)
    assertClose([renderer.camera.near, renderer.camera.far, renderer.camera.fov], [0.0001 + 0.25 * (10000 - 0.0001), 5000, 50],
        'the first valid camera commits the bound and the literal fields together')
})

await test('the live loop refuses frames, reports once per run, and keeps running', async () => {
    const { renderer, pipeline, reported } = bareRenderer()
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0])`))
    await renderer._renderLoop(500)
    await renderer._renderLoop(500)
    assertEqual([reported.length, pipeline.renders, renderer._frameCount], [1, 0, 0], 'two refused frames, one report, no draw')
    await renderer._renderLoop(750)
    assertEqual([pipeline.renders, renderer._frameCount], [1, 1], 'a valid frame draws')
    await renderer._renderLoop(500)
    assertEqual(reported.length, 2, 'a new run of refused frames reports again')
})

await test('a cubemap export at a refused time rejects with no faces', async () => {
    const { renderer } = bareRenderer()
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0])`))
    let refusal = null
    try { await renderer.renderCubemap({ time: 0.5 }) } catch (error) { refusal = error }
    assertEqual(refusal?.code, 'ERR_CAMERA_REFUSED', 'the export rejects')
    assertEqual(await renderer.renderCubemap({ time: 0.75 }), ['faces'], 'a valid time exports')
})

await test('a refused frame of a scene with simulation state advances nothing and renders nothing', async () => {
    const { renderer, pipeline, reported } = bareRenderer()
    const calls = { advance: 0, endSceneSplit: 0, beginView: 0, renderScene: 0, runSceneRender: 0 }
    Object.defineProperty(pipeline, 'hasSimulation', { value: true })
    Object.assign(pipeline, {
        advance: () => { calls.advance++ },
        endSceneSplit: () => { calls.endSceneSplit++ }
    })
    Object.assign(renderer, {
        _isScene: true, _sceneRenderer: {}, _sceneTree: {},
        _beginSceneFrameView: () => { calls.beginView++ },
        _renderScene: async () => { calls.renderScene++ },
        _runSceneRender: async () => { calls.runSceneRender++ }
    })
    renderer._commitProgramCamera(cameraOf(`${H}scene(camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0]), mesh("box")).write(o0)`))
    await renderer.render(0.5)
    await renderer._renderLoop(500)
    assertEqual(calls, { advance: 0, endSceneSplit: 0, beginView: 0, renderScene: 0, runSceneRender: 0 },
        'neither the simulation nor the scene runs for a refused camera')
    assertEqual([pipeline.renders, renderer._frameCount, reported.length], [0, 0, 2], 'no pass and no frame count; render() and the loop each report')
})

await test('a scene cubemap export checks the camera only once it holds the export guard', async () => {
    const { renderer } = bareRenderer()
    Object.assign(renderer, { _isScene: true, _sceneRenderer: {}, _sceneTree: {} })
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 5))`))
    assert(renderer._preflightCamera(0.25) === null, 'the camera commits at 0.25')
    assertClose(renderer.camera.pos[0], -50, 'pos x at 0.25')
    // An export in flight: a second call rejects and leaves the camera alone.
    renderer._cubemapExportActive = true
    let reentrant = null
    try { await renderer.renderCubemap({ time: 0.75 }) } catch (error) { reentrant = error }
    assert(/already in flight/.test(reentrant?.message ?? ''), `the second export rejects, got ${reentrant?.message}`)
    assertClose(renderer.camera.pos[0], -50, 'the export in flight keeps its camera')
    renderer._cubemapExportActive = false
    // A scene render in flight: the export drains it before it checks the camera.
    let finishRender
    renderer._sceneRenderPending = new Promise(resolve => { finishRender = resolve }).then(() => { renderer._sceneRenderPending = null })
    renderer._runSceneCubemapExport = async () => ['faces']
    const exporting = renderer.renderCubemap({ time: 0.75 })
    await Promise.resolve()
    assertClose(renderer.camera.pos[0], -50, 'the camera is unchanged while the render in flight drains')
    finishRender()
    assertEqual(await exporting, ['faces'], 'the export runs after the drain')
    assertClose(renderer.camera.pos[0], 50, 'and commits the camera at its own time')
})

await test('host writes after a cold invalid start take effect on the next frame', async () => {
    const { renderer, pipeline } = bareRenderer()
    pipeline.lastTime = 0.5
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0], fov: 50)`))
    assertEqual(renderer.camera.fov, 60, 'refused at commit: the camera keeps the default camera')
    renderer.camera.pos = [10, 0, 5]
    renderer.camera.fov = 30
    await renderer.render(0.5)
    assertEqual(pipeline.renders, 1, 'the host write makes the frame valid, and it draws')
    assertEqual([renderer.camera.pos, renderer.camera.fov], [[10, 0, 5], 30], 'the host\'s pos and fov hold for that frame')
    await renderer.render(0.75)
    assertClose(renderer.camera.pos[0], 50, 'the pos binding resumes after it')
    assertEqual(renderer.camera.fov, 30, 'the literal fov the host wrote is never replaced by the program\'s')
})

await test('a host write of the value a bound field already holds still holds it for the next frame', async () => {
    const { renderer } = bareRenderer()
    renderer._commitProgramCamera(cameraOf(`${H}camera(fov: osc(type: oscKind.saw))`))
    await renderer.render(0.25)
    assertClose(renderer.camera.fov, 45.5, 'fov at 0.25')
    renderer.camera.fov = 45.5
    await renderer.render(0.75)
    assertClose(renderer.camera.fov, 45.5, 'the written value holds for the next frame')
    await renderer.render(0.75)
    assertClose(renderer.camera.fov, 134.5, 'and the binding resumes after it')
})

await test('dispose() leaves no program camera to evaluate', async () => {
    const { renderer, pipeline } = bareRenderer()
    pipeline.dispose = () => {}
    Object.assign(renderer, { _clearContextRecovery: () => {}, _advanceLifecycle: () => {}, _clearSceneState: () => {} })
    renderer._commitProgramCamera(cameraOf(`${H}camera(pos: vec3(osc(type: oscKind.saw), 0, 0), target: [0, 0, 0])`))
    await renderer.dispose()
    assertEqual([renderer._programCamera, renderer._cameraLiteralPending, renderer._cameraRefusing], [null, null, false], 'the program camera is cleared')
    assert(renderer._preflightCamera(0.5) === null, 'and nothing is refused after it')
})

// ---------------------------------------------------------------------------
// Round trip and format

await test('the statement and the node, with bindings, round-trip to the same IR and a fixed point', async () => {
    const forms = [
        `${H}let sweep = osc(type: oscKind.saw)\ncamera(pos: vec3(sweep, 0, 5), target: [0, 0, 0], up: [0, 1, 0], fov: osc(type: oscKind.sine), height: 2, near: midi(channel: 1), far: 500)`,
        `${H}camera(pos: [osc(type: oscKind.saw), 0, 5], far: audio(band: audioBand.low))`,
        `${H}camera(fov: 30)\nlet a = 1`,
        `${H}scene(camera(pos: vec3(osc(type: oscKind.saw), 3, 8), up: [0, 1, 0], fov: osc(type: oscKind.sine), height: 2), mesh("box")).write(o0)`,
        `${H}let sweep = osc(type: oscKind.saw)\nscene(camera(pos: vec3(sweep, 0, 5), near: 0.5), mesh("box")).write(o0)`
    ]
    for (const src of forms) {
        const first = compile(src)
        const once = unparse(first)
        const second = compile(once)
        assertEqual(errors(second).map(d => d.message), [], `no errors after unparse: ${JSON.stringify(once)}`)
        assertEqual(strip(compileProgramCamera(second)), strip(compileProgramCamera(first)), `the same camera IR for ${JSON.stringify(src)}`)
        assertEqual(strip(second.plans), strip(first.plans), `the same plans for ${JSON.stringify(src)}`)
        assertEqual(unparse(second), once, `a byte-identical second unparse for ${JSON.stringify(src)}`)
    }
})

await test('lets and parts after a camera statement keep their place: round trip, shadowing and seeding', async () => {
    const S = 'search synth\n'
    const roundTrip = (src) => {
        const first = compile(src)
        assertEqual(errors(first).map(d => d.message), [], `no errors for ${JSON.stringify(src)}`)
        const once = unparse(first)
        const second = compile(once)
        assertEqual(errors(second).map(d => d.message), [], `no errors after unparse: ${JSON.stringify(once)}`)
        assertEqual(strip(second.plans), strip(first.plans), `the same plans for ${JSON.stringify(src)} after ${JSON.stringify(once)}`)
        assertEqual(strip(compileProgramCamera(second)), strip(compileProgramCamera(first)), `the same camera for ${JSON.stringify(src)}`)
        assertEqual(unparse(second), once, `a byte-identical second unparse for ${JSON.stringify(src)}`)
        return { first, second, once }
    }
    const alphaOf = (compiled) => compiled.plans[0].chain[0].args.alpha
    roundTrip(`${S}camera(fov: 45)\nlet a = 0.5\nsolid(alpha: a).write(o0)\nrender(o0)`)
    roundTrip(`${S}camera(fov: 45)\npart bg {\n  solid().write(o0)\n}\nuse(bg)\nrender(o0)`)
    const shadowed = roundTrip(`${S}let f = 0.25\ncamera(fov: 45)\nlet f = 0.75\nsolid(alpha: f).write(o0)\nrender(o0)`)
    assertEqual([alphaOf(shadowed.first)?.value ?? alphaOf(shadowed.first), alphaOf(shadowed.second)?.value ?? alphaOf(shadowed.second)], [0.75, 0.75],
        'the let after the camera is the one the chain reads, before and after the round trip')
    const reads = roundTrip(`${S}let f = 45\ncamera(fov: f)\nlet f = 0.5\nsolid(alpha: f).write(o0)\nrender(o0)`)
    assertEqual([compileProgramCamera(reads.second).fields.fov, alphaOf(reads.second)?.value ?? alphaOf(reads.second)], [45, 0.5],
        'the camera reads the let written before it, and the chain the one written after it')
    const seeded = compile(`${S}seed 1\ncamera(fov: 45)\nlet a = rand(0, 1)\nsolid(alpha: a).write(o0)\nrender(o0)`)
    assertEqual(errors(seeded).map(d => d.message), [], 'the seeded program compiles')
    const binding = bindingOf(seeded, 0, 'alpha')
    assertEqual([binding?.kind, binding?.let], ['random', 'a'], 'a random let after the camera is still the step\'s binding')
    // ProgramState writes the renderer's current program back through the unparser.
    const loaded = `${S}camera(fov: 45)\nlet a = 0.5\nsolid(alpha: a).write(o0)\nrender(o0)`
    const state = new ProgramState({ renderer: { currentDsl: loaded } })
    state.fromDsl(loaded)
    const written = state.toDsl()
    assertEqual(errors(compile(written)).map(d => d.message), [], `ProgramState writes a program that compiles: ${JSON.stringify(written)}`)
})

await test('the program camera is expressible in a version 2 Portable package', async () => {
    const pkg = JSON.parse(JSON.stringify({
        format: PORTABLE_FORMAT, version: PORTABLE_VERSION, name: 'Camera Probe', func: 'cameraProbe', namespace: 'user',
        globals: { amount: { type: 'float', default: 0.5, min: 0, max: 1, uniform: 'amount' } },
        passes: { main: { program: 'probe', outputs: { fragColor: 'outputTex' } } },
        defaultProgram: 'search user\nlet sweep = osc(type: oscKind.saw)\ncamera(pos: vec3(sweep, 0, 5), target: [0, 0, 0], up: [0, 1, 0], fov: midi(channel: 1), height: 2, near: 0.1, far: 1000)'
    }))
    const { definition, diagnostics } = normalizePortableDefinition(pkg)
    assertEqual(diagnostics, [], 'the package normalizes without diagnostics')
    assertEqual(definition.defaultProgram, pkg.defaultProgram, 'the camera statement is kept as written')
    const camera = cameraOf(definition.defaultProgram)
    assertEqual([camera.source, camera.bound], ['statement', ['pos', 'fov']], 'its program declares a bound camera')
})

console.error = consoleError
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed > 0 ? 1 : 0)
