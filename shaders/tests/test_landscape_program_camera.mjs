/**
 * render/renderLandscape3d on the program camera, checked without a GPU.
 *
 * The shader's ray setup is mirrored here in double precision: the fragment's
 * image coordinate, the program camera's view, the content's rotation and
 * translation, and the content-to-world mapping. It checks these:
 *
 * - The defaults reproduce 1.x's isometric view. At 1024 x 1024 and at
 *   1920 x 1080, a fixed content point that 1.x's isometric formulas put at
 *   pixel q lies on the ray that the 2.x shader casts through q, within the
 *   width of half a pixel at that point.
 * - The default light gives 1.x's isometric diffuse and specular terms for
 *   fixed content normals, within 1e-5.
 * - The content's [-40, 40] units are the world cube [-1, 1]^3: atlas x is X,
 *   the row within a slice is Y and the slice index is Z, and +Y is up.
 *
 * The rotation the pipeline submits is checked too, for the landscape and the
 * two particle renderers. The parameter is in
 * degrees and the shaders read radians: each submission carries the resolved
 * degrees times pi / 180, in double precision, for constant, default and
 * animated values, at any frame and after a seek back. The pass, its resolved
 * values and another effect's rotation stay as they were.
 */
import assert from 'node:assert/strict'
import definition from '../effects/render/renderLandscape3d/definition.js'
import { defaultProgramCamera, viewMatrix } from '../src/scene/camera-contract.js'
import { mergeIntoEnums, registerEffect, registerOp, registerStarterOps, stdEnums } from '../src/index.js'
import { compileGraph } from '../src/runtime/compiler.js'
import { Pipeline } from '../src/runtime/pipeline.js'

let failures = 0
function check(name, fn) {
    try {
        fn()
        console.log(`PASS: ${name}`)
    } catch (error) {
        failures++
        console.error(`FAIL: ${name}\n  ${error.message}`)
    }
}

const g = definition.globals
const SIZE = 64
const deg = Math.PI / 180

// R = Rz * Ry * Rx, as forwardRotation applies it: X, then Y, then Z.
function rotate(v, [ax, ay, az]) {
    const [cx, sx, cy, sy, cz, sz] = [Math.cos(ax * deg), Math.sin(ax * deg), Math.cos(ay * deg), Math.sin(ay * deg), Math.cos(az * deg), Math.sin(az * deg)]
    let [x, y, z] = v;
    [y, z] = [y * cx - z * sx, y * sx + z * cx];
    [x, z] = [x * cy + z * sy, z * cy - x * sy];
    [x, y] = [x * cz - y * sz, x * sz + y * cz]
    return [x, y, z]
}
function unrotate(v, [ax, ay, az]) {
    const [cx, sx, cy, sy, cz, sz] = [Math.cos(ax * deg), Math.sin(ax * deg), Math.cos(ay * deg), Math.sin(ay * deg), Math.cos(az * deg), Math.sin(az * deg)]
    let [x, y, z] = v;
    [x, y] = [x * cz + y * sz, y * cz - x * sz];
    [x, z] = [x * cy - z * sy, x * sy + z * cy];
    [y, z] = [y * cx + z * sx, z * cx - y * sx]
    return [x, y, z]
}
const add = (a, b) => a.map((v, i) => v + b[i])
const sub = (a, b) => a.map((v, i) => v - b[i])
const scale = (a, s) => a.map(v => v * s)
const dot = (a, b) => a.reduce((sum, v, i) => sum + v * b[i], 0)
const norm = a => scale(a, 1 / Math.hypot(...a))
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

// The shader's viewToWorld: the transpose of the view matrix's rotation
// (column-major, as the uniform holds it).
const viewToWorld = (m, v) => [0, 1, 2].map(i => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2])

// The voxel-space ray the 2.x shader casts through a fragment (renderView).
function ray2x(frag, full, params, camera) {
    const m = viewMatrix(new Float64Array(16), camera)
    const uv = [(frag[0] - full[0] * 0.5) / full[1], (frag[1] - full[1] * 0.5) / full[1]]
    const framed = [(uv[0] + params.panX) / params.zoom, (uv[1] + params.panY) / params.zoom]
    let viewRay, worldOrigin
    if (params.viewMode === 2) {
        const t = Math.tan(camera.fov * deg * 0.5)
        viewRay = [framed[0] * 2 * t, framed[1] * 2 * t, -1]
        worldOrigin = camera.pos
    } else {
        viewRay = [0, 0, -1]
        worldOrigin = add(camera.pos, viewToWorld(m, [framed[0] * camera.height, framed[1] * camera.height, 0]))
    }
    const worldRay = viewToWorld(m, viewRay)
    return {
        origin: scale(add(scale(unrotate(sub(worldOrigin, params.translation), params.rotation), 0.5), [0.5, 0.5, 0.5]), SIZE),
        direction: scale(unrotate(worldRay, params.rotation), 0.5 * SIZE),
        worldRay,
    }
}

// 1.x's isometric pixel of a voxel-space point (landscape.glsl at f574fbab:
// span, right and up, with the ray (-1, -1, -1) through (size * 2.5)^3).
function pixel1x(p, full, zoom1, pan = [0, 0]) {
    const aspect = full[0] / full[1]
    const span = Math.max(1.6329931619, 1.4142135624 / aspect) * SIZE * 1.08 / zoom1
    const right = [0.7071067812, 0, -0.7071067812]
    const up = [-0.4082482905, 0.8164965809, -0.4082482905]
    const c = [SIZE / 2, SIZE / 2, SIZE / 2]
    const d = sub(p, c)
    const uv = [dot(d, right) / span - pan[0], dot(d, up) / span - pan[1]]
    return [uv[0] * full[1] + full[0] * 0.5, uv[1] * full[1] + full[1] * 0.5]
}

// Distance from a point to a ray's line, in the ray's own space.
function offRay(point, r) {
    const d = norm(r.direction)
    const w = sub(point, r.origin)
    return Math.hypot(...cross(w, d))
}

const defaults = {
    viewMode: g.viewMode.default, panX: 0, panY: 0, zoom: g.zoom.default,
    rotation: g.rotation.default, translation: g.translation.default,
}
const camera = defaultProgramCamera()

check('the definition carries Section 7\'s inputs and none of the eight 1.x controls', () => {
    for (const name of ['rotateX', 'rotateY', 'rotateZ', 'posX', 'posY', 'posZ', 'viewScale', 'fieldOfView']) {
        assert.equal(g[name], undefined, `${name} is removed`)
    }
    assert.deepEqual([g.rotation.type, g.rotation.min, g.rotation.max], ['vec3', 0, 360])
    assert.deepEqual([g.translation.type, g.translation.min, g.translation.max, g.translation.default], ['vec3', -100, 100, [0, 0, 0]])
    assert.deepEqual([g.zoom.min, g.zoom.max], [0.01, 100])
    assert.deepEqual([g.panX.min, g.panX.max, g.panY.min, g.panY.max], [-1, 1, -1, 1])
    assert.deepEqual(g.viewMode.choices, { ortho: 1, perspective: 2 })
    assert.equal(g.viewMode.default, 1)
    for (const name of ['rotation', 'translation']) assert.equal(g[name].ui.enabledBy, undefined, `${name} has no gate`)
    assert.ok(Object.values(g).every(spec => spec.ui?.enabledBy === undefined), 'no input has a gate')
})

check('the default rotation turns the isometric view direction to +Z and its up to +Y', () => {
    const toward = rotate(norm([1, 1, 1]), g.rotation.default)
    const up = rotate([-0.4082482905, 0.8164965809, -0.4082482905], g.rotation.default)
    const right = rotate([0.7071067812, 0, -0.7071067812], g.rotation.default)
    for (const [v, want, name] of [[toward, [0, 0, 1], 'toward'], [up, [0, 1, 0], 'up'], [right, [1, 0, 0], 'right']]) {
        assert.ok(Math.hypot(...sub(v, want)) < 1e-6, `${name} ${v}`)
    }
})

check('the default zoom is the isometric fit: 2 / (1.6329931619 * 1.08 * 2)', () => {
    assert.ok(Math.abs(g.zoom.default - 1 / (1.6329931619 * 1.08)) < 1e-6, String(g.zoom.default))
})

for (const full of [[1024, 1024], [1920, 1080]]) {
    check(`at ${full[0]} x ${full[1]}, fixed content points project where 1.x's isometric view puts them, within 0.5 pixel`, () => {
        // The cube's corners, its centre, face centres and interior points.
        const points = []
        for (const x of [0, SIZE]) for (const y of [0, SIZE]) for (const z of [0, SIZE]) points.push([x, y, z])
        points.push([32, 32, 32], [32, 64, 32], [0, 32, 32], [32, 32, 64], [10, 50, 20], [55, 5, 40], [17.5, 33.25, 60])
        // Half a pixel at the point, in voxel units: 1.x's span over the
        // output height, halved.
        const halfPixel = 0.5 * Math.max(1.6329931619, 1.4142135624 / (full[0] / full[1])) * SIZE * 1.08 / full[1]
        let worst = 0
        for (const p of points) {
            const q = pixel1x(p, full, 1)
            const r = ray2x(q, full, defaults, camera)
            worst = Math.max(worst, offRay(p, r) / halfPixel)
        }
        assert.ok(worst <= 1, `the worst point is ${worst.toFixed(6)} of half a pixel off the ray`)
        console.log(`  worst point: ${worst.toExponential(3)} of half a pixel`)
    })
}

check('pan is applied before the zoom, as in 1.x', () => {
    const full = [1920, 1080]
    // Half a pixel at 1.x zoom 1.7, in voxel units.
    const halfPixel = 0.5 * 1.6329931619 * SIZE * 1.08 / 1.7 / full[1]
    for (const pan of [[0.2, -0.31], [-0.5, 0.4]]) {
        const p = [20, 40, 12]
        const r = ray2x(pixel1x(p, full, 1.7, pan), full, { ...defaults, zoom: defaults.zoom * 1.7, panX: pan[0], panY: pan[1] }, camera)
        assert.ok(offRay(p, r) < halfPixel, `pan ${pan}: ${offRay(p, r)} against half a pixel ${halfPixel}`)
    }
})

// lighting() in both shaders: ambient + max(n.l, 0) * diffuse, and specular
// pow(max(n.h, 0), 32) with h the normalized light plus view direction.
const terms = (n, light, view) => {
    const l = norm(light)
    return [Math.max(dot(n, l), 0), Math.max(dot(n, norm(add(l, view))), 0) ** 32]
}

check('the default light gives 1.x\'s isometric diffuse and specular terms within 1e-5', () => {
    // 1.x lights the isometric view in the content's frame: light (-0.4,
    // 0.85, 0.6), view direction (1, 1, 1)/sqrt(3). 2.x lights in the world:
    // the normal turned by the rotation, the default light, and the view
    // direction toward the orthographic camera, -worldRay.
    const r = ray2x([512, 512], [1024, 1024], defaults, camera)
    const view2 = norm(scale(r.worldRay, -1))
    const normals = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], norm([1, 1, 1]), norm([1, 2, 0.5]), norm([-0.3, 1, 0.2])]
    let worst = 0
    for (const n of normals) {
        const one = terms(n, [-0.4, 0.85, 0.6], [0.5773502692, 0.5773502692, 0.5773502692])
        const two = terms(rotate(n, g.rotation.default), g.lightDirection.default, view2)
        worst = Math.max(worst, ...one.map((v, i) => Math.abs(v - two[i])))
    }
    assert.ok(worst < 1e-5, `the largest difference is ${worst}`)
    console.log(`  largest difference: ${worst.toExponential(3)}`)
})

check('content to world: known atlas cells sit at known world points', () => {
    // Voxel (i, j, k) is atlas x i, row j within slice k. Its centre is at
    // ((i + 0.5) / size * 2 - 1, ...) in the content's frame, which is the
    // world frame with no rotation or translation. The landscape fills whole
    // cells, so the cube's faces are at -1 and +1.
    const identity = { ...defaults, rotation: [0, 0, 0], translation: [0, 0, 0] }
    const toWorld = p => sub(scale(p, 2 / SIZE), [1, 1, 1])
    for (const [cell, world] of [
        [[0, 0, 0], [-1 + 1 / SIZE, -1 + 1 / SIZE, -1 + 1 / SIZE]],
        [[SIZE - 1, 0, 0], [1 - 1 / SIZE, -1 + 1 / SIZE, -1 + 1 / SIZE]],
        [[0, SIZE - 1, 0], [-1 + 1 / SIZE, 1 - 1 / SIZE, -1 + 1 / SIZE]],
        [[0, 0, SIZE - 1], [-1 + 1 / SIZE, -1 + 1 / SIZE, 1 - 1 / SIZE]],
    ]) {
        const centre = add(cell, [0.5, 0.5, 0.5])
        assert.ok(Math.hypot(...sub(toWorld(centre), world)) < 1e-12, `cell ${cell}`)
        // The ray the shader casts toward that world point, from the default
        // camera in perspective, passes through the cell's centre.
        const m = viewMatrix(new Float64Array(16), camera)
        const v = [0, 1, 2].map(i => m[i] * world[0] + m[4 + i] * world[1] + m[8 + i] * world[2] + m[12 + i])
        const t = Math.tan(camera.fov * deg * 0.5)
        const uv = [v[0] / -v[2] / (2 * t), v[1] / -v[2] / (2 * t)]
        const frag = [uv[0] * 1080 + 960, uv[1] * 1080 + 540]
        const r = ray2x(frag, [1920, 1080], { ...identity, viewMode: 2, zoom: 1 }, camera)
        assert.ok(offRay(centre, r) < 1e-9, `cell ${cell}: ${offRay(centre, r)}`)
    }
    // +Y is up: the top row of a slice is above its bottom row on screen.
    const low = ray2x([960, 540], [1920, 1080], { ...identity, viewMode: 2, zoom: 1 }, camera)
    assert.ok(low.direction[1] === 0 && low.origin[1] === SIZE / 2, 'the centre ray runs along -Z through the cube centre')
})

// The pipeline's submissions of the landscape pass.
mergeIntoEnums(stdEnums)
async function load(namespace, name) {
    const exported = (await import(`../effects/${namespace}/${name}/definition.js`)).default
    const instance = typeof exported === 'function' ? new exported() : exported
    register(namespace, instance)
}
function register(namespace, instance) {
    for (const key of [instance.func, `${namespace}.${instance.func}`]) registerEffect(key, instance)
    registerOp(`${namespace}.${instance.func}`, {
        name: instance.func,
        args: Object.entries(instance.globals || {}).map(([arg, spec]) => ({ name: arg, ...spec }))
    })
    const reads = (instance.passes || []).some(p => Object.values(p.inputs || {}).some(v => ['inputTex', 'inputTex3d'].includes(v)))
    if (!reads) registerStarterOps([`${namespace}.${instance.func}`])
}
await load('synth', 'solid')
await load('synth3d', 'heightmap3d')
await load('render', 'renderLandscape3d')
await load('render', 'pointsEmit')
await load('render', 'pointsRender')
await load('render', 'pointsBillboardRender')
// Another effect with a rotation uniform, which keeps its own units.
register('render', {
    name: 'rotationProbe', namespace: 'render', func: 'rotationProbe',
    globals: { rotation: { type: 'vec3', default: [10, 20, 30], min: 0, max: 360, uniform: 'rotation' } },
    passes: [{ type: 'render', program: 'rotationProbe', outputs: { color: 'outputTex' } }]
})

// Each submitted pass's rotation, as the backend receives it.
function submissions(dsl) {
    const graph = compileGraph(dsl)
    const pipeline = new Pipeline(graph, null)
    const submitted = []
    pipeline.backend = { executePass: (pass) => submitted.push({ id: pass.id, rotation: pass.uniforms?.rotation }) }
    pipeline.getFrameState = () => ({})
    pipeline.updateFrameSurfaceBindings = () => {}
    const find = (func) => graph.passes.find(p => p.effectFunc === func)
    // Every pass of an effect that reads the rotation.
    const all = (func) => graph.passes.filter(p => p.effectFunc === func && p.uniforms?.rotation !== undefined)
    // The rotations a pass submits at a time: none when the pass is skipped.
    const trySubmit = (pass, time) => {
        submitted.length = 0
        pipeline.executeGraphPass(pass, time)
        return submitted.filter(s => s.id === pass.id).map(s => Array.from(s.rotation))
    }
    const submit = (pass, time) => {
        submitted.length = 0
        pipeline.executeGraphPass(pass, time)
        const own = submitted.filter(s => s.id === pass.id)
        assert.equal(own.length, 1, `one submission of ${pass.id}`)
        return Array.from(own[0].rotation)
    }
    const resolved = (pass, time) => Array.from(pipeline.resolvePassUniforms(pass, time).uniforms.rotation)
    return { find, all, submit, trySubmit, resolved }
}
const H3 = 'search synth, synth3d, render\nheightmap3d(heightTex: solid(color: #ffffff), volumeSize: x16)'
const radians = (degrees) => degrees.map(d => d * Math.PI / 180)
const snapshot = (pass) => JSON.stringify(pass.uniforms.rotation)

check('a constant rotation is submitted in radians, and the pass keeps its degrees', () => {
    const run = submissions(`${H3}.renderLandscape3d(rotation: vec3(253.820303, 37.5, 146.677196)).write(o0)\nrender(o0)`)
    const pass = run.find('renderLandscape3d')
    const before = pass.uniforms.rotation
    const kept = snapshot(pass)
    for (const time of [0, 0.5, 0]) assert.deepEqual(run.submit(pass, time), radians([253.820303, 37.5, 146.677196]), `at ${time}`)
    assert.ok(pass.uniforms.rotation === before && snapshot(pass) === kept, 'the pass keeps its rotation in degrees')
})

check('the default rotation is submitted in radians', () => {
    const run = submissions(`${H3}.renderLandscape3d().write(o0)\nrender(o0)`)
    assert.deepEqual(run.submit(run.find('renderLandscape3d'), 0), radians(g.rotation.default))
})

check('an animated rotation is submitted in radians at each frame, and after a seek back', () => {
    const run = submissions(`${H3}.renderLandscape3d(rotation: vec3(253.820303, osc(type: oscKind.sine), 146.677196)).write(o0)\nrender(o0)`)
    const pass = run.find('renderLandscape3d')
    const kept = snapshot(pass)
    const frames = [0.1, 0.35, 0.1, 0.1].map(time => {
        const degrees = run.resolved(pass, time)
        const submitted = run.submit(pass, time)
        assert.deepEqual(submitted, radians(degrees), `at ${time}`)
        return submitted
    })
    assert.notDeepEqual(frames[0], frames[1], 'the bound component moves between frames')
    assert.deepEqual(frames[2], frames[0], 'a seek back submits the same radians')
    assert.deepEqual(frames[3], frames[0], 'a repeated frame is not converted twice')
    assert.equal(snapshot(pass), kept, 'the pass keeps its binding and its degrees')
})

check('another effect\'s rotation is submitted as it resolves', () => {
    const run = submissions('search render\nrotationProbe(rotation: vec3(10, 20, 30)).write(o0)\nrender(o0)')
    assert.deepEqual(run.submit(run.find('rotationProbe'), 0), [10, 20, 30])
})

// The particle renderers on the program camera take their rotation in radians
// the same way, in every pass whose shader reads it: the deposit, the defocused
// deposit and, for alpha blending, the depth keys. Each case names the passes
// that run, so a pass that is skipped cannot satisfy the check.
const READS_ROTATION = /^(depthKeys|deposit|depositDefocus)_/
for (const [func, mode, expected] of [
    ['pointsRender', 'viewMode: ortho', ['deposit_1']],
    ['pointsRender', 'viewMode: perspective', ['deposit_2']],
    ['pointsBillboardRender', 'viewMode: perspective', ['deposit_2']],
    ['pointsBillboardRender', 'viewMode: perspective, aperture: 10', ['depositDefocus_2', 'deposit_2']],
    ['pointsBillboardRender', 'viewMode: ortho, blendMode: alpha', ['deposit_alpha_1', 'depthKeys_1']],
    ['pointsBillboardRender', 'viewMode: perspective, blendMode: alpha', ['deposit_alpha_2', 'depthKeys_2']],
]) {
    const program = (rotation) => `search synth, render\nsolid(color: #ffffff).pointsEmit(stateSize: x64).${func}(${mode}, ${rotation}).write(o0)\nrender(o0)`
    // Each submission of a pass that reads the rotation, by pass name.
    const collect = (run, times) => {
        const byName = new Map()
        for (const pass of run.all(func).filter(p => READS_ROTATION.test(p.name))) {
            for (const time of times) {
                for (const submitted of run.trySubmit(pass, time)) {
                    if (!byName.has(pass.name)) byName.set(pass.name, [])
                    byName.get(pass.name).push({ pass, time, submitted })
                }
            }
        }
        return byName
    }
    check(`${func} (${mode}): ${expected.join(' and ')} submit a constant rotation in radians, and keep their degrees`, () => {
        const run = submissions(program('rotation: vec3(17.188734, 324.73561, 146.677196)'))
        const kept = run.all(func).map(snapshot)
        const byName = collect(run, [0, 0.5, 0])
        assert.deepEqual([...byName.keys()].sort(), [...expected].sort(), 'the passes that read the rotation and run')
        for (const list of byName.values()) {
            for (const { pass, time, submitted } of list) assert.deepEqual(submitted, radians([17.188734, 324.73561, 146.677196]), `${pass.name} at ${time}`)
        }
        assert.deepEqual(run.all(func).map(snapshot), kept, 'the passes keep their rotation in degrees')
    })
    check(`${func} (${mode}): an animated rotation is submitted in radians at each frame, and after a seek back`, () => {
        const run = submissions(program('rotation: vec3(osc(type: oscKind.sine), 0, 330)'))
        const kept = run.all(func).map(snapshot)
        const byName = collect(run, [0.1, 0.35, 0.1])
        assert.deepEqual([...byName.keys()].sort(), [...expected].sort(), 'the passes that read the rotation and run')
        for (const [name, list] of byName) {
            for (const { pass, time, submitted } of list) assert.deepEqual(submitted, radians(run.resolved(pass, time)), `${name} at ${time}`)
            const frames = list.map(entry => entry.submitted)
            assert.notDeepEqual(frames[0], frames[1], `${name}: the bound component moves between frames`)
            assert.deepEqual(frames[2], frames[0], `${name}: a seek back submits the same radians`)
        }
        assert.deepEqual(run.all(func).map(snapshot), kept, 'the passes keep their binding and their degrees')
    })
}

if (failures) {
    console.error(`\n${failures} check(s) failed`)
    process.exit(1)
}
console.log('\nAll landscape program-camera checks passed.')
