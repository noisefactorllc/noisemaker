import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { compileScene, compileScenes } from '../src/rendering/scene-compiler.js'
import { SceneRenderer } from '../src/rendering/scene-renderer.js'
import { CasterBoxes, SHADOW_MAP_SIZE, ShadowView } from '../src/rendering/shadow-fit.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { shadowDepthShader, shadowReadingWGSL } from '../src/rendering/shadow-shaders.js'
import { volumeFragmentGLSL, volumeFragmentWGSL } from '../src/rendering/volume-shaders.js'
import { computeProgramOverlap } from '../src/runtime/tiling.js'
import { MAX_SHADOWED_LIGHTS } from '../src/scene/light.js'
import { createReplicationPlan } from '../src/scene/replicate.js'
import { SceneTree } from '../src/scene/tree.js'

const program = children => `search synth\nscene(\n  ${children}\n).write(o0)\nrender(o0)\n`
const ir = children => compileScene(compile(program(children)))
const SUN = 'light(type: "directional", dir: [-1, -2, -1], shadow: true)'
const BOX = 'mesh("box")'

test('shadow compiles to a flag on a directional light, and false to nothing', () => {
    assert.deepEqual(ir(`${SUN}, ${BOX}`).lights, [{ type: 'directional', color: [1, 1, 1], intensity: 1, direction: [-1, -2, -1], shadow: true }])
    assert.deepEqual(ir(`light(shadow: true), ${BOX}`).lights[0].shadow, true)
    assert.deepEqual(ir(`light(shadow: false), ${BOX}`), ir(`light(), ${BOX}`))
    assert.equal(Object.hasOwn(ir(`light(), ${BOX}`).lights[0], 'shadow'), false)
    const { lights } = SceneTree.fromIR(ir(`${SUN}, light(), light(type: "point"), group(rot: [0, 90, 0], ${SUN}), ${BOX}`))
    assert.deepEqual(lights.map(light => light.shadow), [true, false, false, true])
})

test('shadow refuses each invalid program at its own place', () => {
    // [children, message, the text at the reported place, how often that text stands before it]
    const refusals = [
        [`${SUN}, ${SUN}, light(shadow: false), ${SUN}, ${BOX}`, /At most 2 lights of a scene can cast shadows/, 'true', 2],
        [`${SUN}, group(${SUN}), group(${SUN}), ${BOX}`, /At most 2 lights of a scene can cast shadows/, 'true', 2],
        [`light(type: "point", shadow: true), ${BOX}`, /Unknown keyword 'shadow' for light\(\)/, 'true', 0],
        [`light(type: "spot", shadow: false), ${BOX}`, /Unknown keyword 'shadow' for light\(\)/, 'false', 0],
        [`light(shadow: 1), ${BOX}`, /shadow must be true or false; found '1'/, '1', 0],
        [`light(shadow: "yes"), ${BOX}`, /shadow must be true or false; found '"yes"'/, '"yes"', 0],
        [`light(shadow: [true]), ${BOX}`, /shadow must be true or false; found '\[\.\.\.\]'/, '[true]', 0],
        [`light(shadow: osc(type: oscKind.sine)), ${BOX}`, /light\(\) shadow does not accept osc\(\), midi\(\) or audio\(\)/, 'osc(', 0],
        [`light(shadow: midi(channel: 1)), ${BOX}`, /light\(\) shadow does not accept osc\(\), midi\(\) or audio\(\)/, 'midi(', 0],
        // A bare name has no place of its own. The light has.
        [`light(shadow: maybe), ${BOX}`, /Unknown identifier 'maybe' in scene\(\)/, 'light(', 0]
    ]
    const wrong = []
    for (const [children, message, where, before] of refusals) {
        let error
        try { ir(children) } catch (caught) { error = caught }
        assert.ok(error, `compiled: ${children}`)
        assert.match(error.message, message, children)
        const source = program(children)
        let at = -1
        for (let i = 0; i <= before; i++) at = source.indexOf(where, at + 1)
        const lines = source.slice(0, at).split('\n')
        const place = `at line ${lines.length} col ${lines.at(-1).length + 1}`
        if (!error.message.endsWith(place)) wrong.push(`${children}: ${error.message}, expected ${place}`)
    }
    assert.deepEqual(wrong, [])
})

test('shadow prints as it was written', () => {
    const text = unparse(compile(program(`light(shadow: true, dir: [0, -1, 0]), light(shadow: false), ${BOX}`)))
    assert.match(text, /light\(shadow: true, dir: \[0, -1, 0\]\)/)
    assert.match(text, /light\(shadow: false\)/)
    assert.equal(unparse(compile(text)), text)
})

test('each shadowed light counts as one more view of the copies', () => {
    const views = children => {
        const { budget } = createReplicationPlan(ir(`${children}, replicate(copies: 4, translation: [1, 0, 0], mesh("box"))`))
        return budget.totalSubmittedVertices / budget.totalVerticesPerView
    }
    // A written intensity of 0 draws no map, as gi(intensity: 0) draws no guide.
    assert.deepEqual([views('light()'), views(SUN), views(`${SUN}, light(shadow: true, intensity: 0)`), views(`gi(), ${SUN}`), views(`gi(), ${SUN}, ${SUN}`)], [1, 2, 2, 3, 4])
})

test('a scene that its shadows take over the vertex budget is refused, and one with a loaded mesh when its tree is built', () => {
    // 1,200 spheres of 118,800 vertices fit into one view, and not into two.
    const over = /workload 285120000 .*exceeds budget 268435456/
    const copies = mesh => `replicate(copies: 1200, translation: [1, 0, 0], ${mesh})`
    const spheres = copies('mesh("sphere", segments: 200)')
    assert.equal(createReplicationPlan(ir(`light(), ${spheres}`)).budget.totalSubmittedVertices, 142560000)
    assert.throws(() => ir(`${SUN}, ${spheres}`), over)
    const loaded = new Map([['mesh0', { snapshot: { meshId: 'mesh0', generation: 1, vertexCount: 118800 } }]])
    const build = light => SceneTree.fromIR(ir(`${light}, ${copies('mesh(mesh0)')}`), loaded)
    assert.equal(build('light()')._replicationPlan.budget.totalSubmittedVertices, 142560000)
    assert.throws(() => build(SUN), over)
})

/** The boxes of a scene, and a fit for each of its shadowed lights. */
function fits(children, time = 0) {
    const tree = SceneTree.fromIR(ir(children))
    if (tree.hasReplicateNodes) tree.expandReplicatedInstances(time)
    const meshes = new MeshRenderer({ createTexture() {}, uploadMeshData() {} }, 'glsl')
    const boxes = new CasterBoxes()
    boxes.collect(tree.getMeshNodes(), tree.getVolumeNodes(), node => meshes.getBounds(node.meshType, node.meshParams))
    return tree.lights.filter(light => light.shadow).map(light => {
        const view = new ShadowView()
        const direction = light.worldDirection ?? light.direction
        const length = Math.hypot(...direction)
        const used = view.fit(direction.map(v => v / length), boxes)
        return { view, boxes, used, aside: view.aside.map(i => boxes.owners[i].id), idle: [...view.idle].map(node => node.id) }
    })
}
test('shadow fitting encloses vertex deformation without changing the source mesh box', () => {
    const source = 'mesh("box", size: [2, 4, 6])'
    for (const [mode, x, y, z] of [
        ['twist', Math.sqrt(10), 2, Math.sqrt(10)], ['bend', 3, 3, 3],
        ['taper', 2, 2, 6], ['wave', 1, 2.5, 3], ['noise', 1, 2.5, 3]
    ]) {
        const [fit] = fits(SUN + ', ' + source + '.deform(mode: "' + mode + '", strength: 0.5), ' + source)
        const reach = i => [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map(axis => fit.boxes.reach(i, ...axis))
        assert.deepEqual(reach(0), [x, y, z])
        assert.deepEqual(reach(1), [1, 2, 3])
    }
})

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const plane = (id, size, rest = '') => `mesh("plane", id: "${id}", width: ${size}, height: ${size}${rest})`
const GROUP = 'mesh("sphere", id: "ball", radius: 0.7, pos: [-1.2, 0.7, 0.4]), mesh("box", id: "crate", size: [1, 1.4, 1], pos: [0.7, 0.7, -0.5], rot: [0, 25, 0])'

test('the depth pass draws a grazing plane with its original model matrix', () => {
    const tree = SceneTree.fromIR(ir('light(shadow: true, dir: [0, -1, 0]), ' +
        plane('sheet', 2, ', rot: [89.99, 0, 0]') + ', ' + BOX))
    const nodes = tree.getMeshNodes()
    const sheet = nodes.find(node => node.meshType === 'plane')
    const model = Array.from(sheet.getWorldMatrix())
    const drawn = []
    const backend = {
        createTexture() {}, uploadMeshData() {},
        executePasses(passes) { drawn.push(...passes) }
    }
    const meshRenderer = new MeshRenderer(backend, 'glsl')
    const shadows = new ShadowRenderer(backend, 'glsl')
    shadows.prepare(tree.lights, nodes, [], meshRenderer)
    shadows.draw({ frameIndex: 1 }, { meshRenderer, volumeRenderer: { buildVolumePasses: () => [] } },
        nodes, [], tree.materials, null, 1)
    assert.ok(drawn.some(pass => pass.uniforms.u_modelMatrix[9] !== 0))
    const pass = drawn.find(p => p.uniforms.u_modelMatrix[9] !== 0)
    assert.deepEqual(Array.from(pass.uniforms.u_modelMatrix), model)
})

test('shadow fits retain distant copies through growth and clear the previous frame', () => {
    const boxes = new CasterBoxes()
    const view = new ShadowView()
    const renderer = new MeshRenderer({ createTexture() {}, uploadMeshData() {} }, 'glsl')
    const collect = children => {
        const tree = SceneTree.fromIR(ir(`${SUN}, ${children}`))
        if (tree.hasReplicateNodes) tree.expandReplicatedInstances(0)
        boxes.collect(tree.getMeshNodes(), [], node => renderer.getBounds(node.meshType, node.meshParams))
        return view.fit([0, -1, 0], boxes)
    }
    assert.ok(collect(`${plane('floor', 500)}, mesh("sphere", pos: [0, 2, 0])`))
    assert.equal(view.idle.size, 1)
    assert.ok(collect('iterate(i: 70, mesh("sphere", pos: [100 + i.index, i.index, -80]))'))
    assert.equal(boxes.count, 70)
    assert.equal(view.idle.size, 0)
    assert.deepEqual(view.aside, [])
    for (let i = 0; i < boxes.count; i++) {
        assert.equal(boxes.along(i, 1, 0, 0), 100 + i)
        assert.equal(boxes.along(i, 0, 1, 0), i)
        assert.ok(Math.abs(100 + i - view.middle[0]) + 1 < view.half)
        assert.ok(Math.abs(80 - view.middle[1]) + 1 < view.half)
        assert.ok(-i - 1 > view.near && -i + 1 < view.near + view.range)
    }
    assert.ok(collect('mesh("sphere", pos: [-20, 1, 10])'))
    assert.equal(boxes.count, 1)
    assert.ok(view.half < 2)
    assert.ok(Math.abs(view.middle[0] + 20) <= view.texel / 2)
    assert.ok(Math.abs(view.middle[1] + 10) <= view.texel / 2)
    boxes.collect([], [], () => null)
    assert.equal(view.fit([0, -1, 0], boxes), false)
    assert.deepEqual(boxes.owners, [])
})

test('an object that has shrunk to nothing does not widen a map', () => {
    const of = children => fits(`light(shadow: true, dir: [-1, -2, -1]), ${plane('floor', 20)}, ${GROUP}${children}`)[0].view
    const [half, range] = [of('').half, of('').range]
    for (const scale of ['[0, 0, 0]', '[2, 0, 0]', '[0, 0, 3]']) {
        for (const children of [`, mesh("sphere", pos: [1000, 1, 0], scale: ${scale})`, `, group(scale: ${scale}, mesh("box", pos: [1000, 1, 0]))`]) {
            const view = of(children)
            assert.deepEqual([view.half, view.range], [half, range], children)
        }
    }
    // Rounding can leave a line some width, and with one more turn an axis of its own.
    for (const children of [
        'scale: [1, 0, 0], rot: [0, 0, 25], mesh("box", rot: [0, 0, 30])',
        'scale: [1, 0, 0], rot: [0, 0, 25], group(rot: [0, 0, 30], mesh("box", rot: [0, 0, 60]))',
        // One scale of 0 is enough for a plane, and for a box that has another one.
        'scale: [1, 1, 0], rot: [0, 25, 0], mesh("plane", rot: [0, 30, 0])',
        'scale: [1, 1, 0], rot: [0, 25, 0], mesh("box", scale: [1, 0, 1], rot: [0, 30, 0])',
        // A plane that stands on the direction that goes. No scale above or below makes a face of the line again.
        'scale: [1, 0, 1], mesh("plane", rot: [90, 0, 0])',
        'scale: [1, 0.0001, 1], group(scale: [1, 0, 1], mesh("plane", rot: [90, 0, 0]))',
        'scale: [1, 0, 1], group(scale: [1, 0.00001, 100000], mesh("plane", rot: [90, 0, 0]))',
        'scale: [128, 0, 128], group(rot: [10, 0, 0], mesh("plane", rot: [80, 0, 0], scale: [0.0078125, 0.0078125, 0.0078125]))'
    ]) {
        const line = of(`, group(pos: [1000, 1, 0], ${children})`)
        assert.deepEqual([line.half, line.range], [half, range], children)
    }
    // A flat one still has a surface, and so has a thin one.
    for (const scale of ['[1, 0, 1]', '[1, 0.0001, 0.0001]', '[0, 1, 1]']) assert.ok(of(`, mesh("sphere", pos: [1000, 1, 0], scale: ${scale})`).half > 10 * half, scale)
    // So does a plane that is almost pressed into a line.
    assert.ok(of(', group(pos: [1000, 1, 0], scale: [1, 0, 1], mesh("plane", rot: [89.999, 0, 0]))').half > 10 * half)
    // And so does a sheet that is pressed flat, however large or small the scales beside the 0 and above it are.
    for (const sheet of [
        `scale: [0.001, 1, 0.001], group(scale: [1, 0, 1], ${plane('sheet', 1000, ', rot: [45, 0, 45]')})`,
        `scale: [0.001, 2000, 0.001], group(scale: [1, 0, 1], ${plane('sheet', 1000, ', rot: [45, 0, 45]')})`,
        `scale: [1000, 1, 1000], ${plane('sheet', 1000, ', scale: [0.0000005, 0, 0.0000005]')}`
    ]) {
        const { used, boxes } = fits(`light(shadow: true, dir: [0, -1, 0]), ${plane('floor', 10)}, group(pos: [0, 0.5, 0], ${sheet})`)[0]
        assert.deepEqual([used, boxes.count], [true, 2], sheet)
    }
    // Of a strip a million times as long as wide the map can still show four texels.
    const strip = fits('light(shadow: true, dir: [0, -1, 0]), mesh("plane", width: 0.02, height: 0.02), mesh("plane", width: 1000, height: 0.00095, pos: [0, 0.1, 0])')[0]
    assert.ok(strip.used && strip.view.texel < 0.00025, `${strip.view.texel}`)
    // Nor does a stretched and turned plane, whose axes nearly meet.
    assert.ok(fits('light(shadow: true, dir: [0, -1, 0]), mesh("plane", width: 0.02, height: 0.02), group(pos: [0, 0.1, 0], scale: [1000, 1, 0.00047], mesh("plane", width: 1, height: 1, rot: [0, 45, 0]))')[0].used)
    // Beside a floor alone nothing is left that needs a map.
    assert.equal(fits(`light(shadow: true, dir: [-1, -2, -1]), ${plane('floor', 20)}, mesh("sphere", scale: [0, 0, 0])`)[0].used, false)
})

test('a map ends behind every point that the plane of a lit surface reaches', () => {
    // An empty texel holds the end of the range. A comparison looks up to two texels aside in both
    // directions, and the steepest slope is 64.
    for (const direction of ['[0, -1, 0]', '[-1, -0.02, 0]', '[0.3, -1, 0.7]']) for (const children of [
        `${plane('floor', 40)}, ${GROUP}`,
        'mesh("plane", width: 1, height: 8, rot: [0, 0, 87]), mesh("sphere", radius: 0.25, pos: [3, 0, 0]), mesh("sphere", radius: 0.25, pos: [-3, 0, 0])',
        'mesh("sphere", radius: 0.001)',
        `${plane('floor', 4000)}, ${GROUP}`
    ]) {
        const [{ view, boxes, used }] = fits(`light(shadow: true, dir: ${direction}), ${children}`)
        assert.ok(used, children)
        let last = -Infinity
        for (let i = 0; i < boxes.count; i++) last = Math.max(last, boxes.along(i, ...view.forward) + boxes.reach(i, ...view.forward))
        assert.ok(view.near + view.range - last > 2 * Math.SQRT2 * 64 * view.texel, `${children}, light ${direction}`)
    }
})

test('the axes of a map stand at right angles for every light, and turn evenly with it', () => {
    const view = new ShadowView()
    const aim = direction => {
        const length = Math.hypot(...direction)
        view.aim(direction.map(v => v / length))
        const { right, up, forward } = view
        for (const [a, b, wanted] of [[right, right, 1], [up, up, 1], [forward, forward, 1], [right, up, 0], [right, forward, 0], [up, forward, 0]]) {
            assert.ok(Math.abs(dot(a, b) - wanted) < 1e-12, `${direction}: ${dot(a, b)}`)
        }
        return [...right, ...up]
    }
    for (let i = 0; i < 2000; i++) aim([Math.sin(i * 1.7), Math.cos(i * 2.3), Math.sin(i * 0.9 + 1)])
    for (const y of [-1, 1]) {
        for (const tilt of [0, 1e-160, 1e-30, 1e-9, 1e-6, 1e-3]) for (const way of [0, 1, 3, 5]) aim([tilt * Math.cos(way), y, tilt * Math.sin(way)])
    }
    assert.deepEqual([aim([0, -1, 0]).slice(0, 3), aim([0, 1, 0]).slice(0, 3)].map(axis => axis.map(v => v + 0)), [[1, 0, 0], [1, 0, 0]])
    // Through straight down, in steps of 0.01 degrees.
    const step = Math.PI / 18000
    let last = null
    for (let i = -300; i <= 300; i++) {
        const axes = aim([0.8 * Math.sin(i * step), -Math.cos(i * step), 0.6 * Math.sin(i * step)])
        if (last) for (const at of [0, 3]) assert.ok(Math.hypot(...[0, 1, 2].map(k => axes[at + k] - last[at + k])) <= 2 * step)
        last = axes
    }
})

test('the square holds every mesh that it does not set aside, and the range holds every mesh', () => {
    const scene = `${plane('floor', 40)}, ${GROUP}, replicate(copies: 5, translation: [0.4, 0.3, 0], mesh("cone", id: "peg", height: 0.5, radius: 0.1)), group(scale: [2, 1, 1], rot: [10, 20, 30], mesh("torus", id: "sheared", rot: [40, 0, 0]))`
    for (const dir of ['[-0.6, -1, -0.35]', '[0, -1, 0]', '[1, -0.1, 0.4]', '[0.3, 1, 0.2]']) {
        const [{ view, boxes }] = fits(`light(shadow: true, dir: ${dir}), ${scene}`)
        const { right, up, forward, middle, near, range, texel } = view
        for (let i = 0; i < boxes.count; i++) {
            const depth = boxes.along(i, ...forward)
            const deep = boxes.reach(i, ...forward)
            assert.ok(depth - deep > near && depth + deep < near + range, `${dir}: mesh ${i} leaves the range`)
            if (view.aside.includes(i)) continue
            for (const [axis, at] of [[right, 0], [up, 1]]) {
                const free = view.half - Math.abs(boxes.along(i, ...axis) - middle[at]) - boxes.reach(i, ...axis)
                assert.ok(free >= 4.499 * texel, `${dir}: mesh ${i} has ${free / texel} texels`)
            }
        }
        assert.ok(Math.abs(middle[0] / texel - Math.round(middle[0] / texel)) < 1e-6)
        assert.ok(Math.abs(Math.log2(view.half) * 8 - Math.round(Math.log2(view.half) * 8)) < 1e-9)
    }
})

test('a floor of any size leaves the same square', () => {
    const of = size => fits(`${SUN}, ${plane('floor', size)}, ${GROUP}`)[0]
    const [small, middle, large] = [10, 100, 1000].map(of)
    for (const { view, aside, idle } of [middle, large]) {
        assert.deepEqual([view.half, ...view.middle, ...view.right, ...view.up], [small.view.half, ...small.view.middle, ...small.view.right, ...small.view.up])
        assert.deepEqual([aside, idle], [['floor'], ['floor']])
    }
    assert.ok(small.view.texel < 0.003)
})

test('large flat meshes are set aside only when they shadow none of each other', () => {
    const aside = (children, sun = '[-1, -2, 0]') => { const [{ aside, idle, used }] = fits(`light(shadow: true, dir: ${sun}), ${children}`); return [aside, idle, used] }
    const floor = plane('floor', 20)
    // A wall that stands on the floor and leans away from the light clears it, and the floor clears the wall.
    assert.deepEqual(aside(`${floor}, mesh("box", id: "wall", size: [0.2, 14, 20], pos: [-10.1, 7, 0]), ${GROUP}`), [['floor', 'wall'], ['floor', 'wall'], true])
    // One that dips below it does not.
    assert.deepEqual(aside(`${floor}, mesh("box", id: "wall", size: [0.2, 14, 20], pos: [-9, 6, 0]), ${GROUP}`), [['floor'], [], true])
    // A canopy over the floor shadows it. Set aside alone, it still shadows the group.
    assert.deepEqual(aside(`${plane('floor', 8)}, ${plane('canopy', 20, ', pos: [0, 5, 0]')}, ${GROUP}`), [['canopy'], [], true])
    // Round and loaded meshes stay, and so does a box whose normals point inward.
    assert.deepEqual(aside(`${floor}, mesh("sphere", id: "dome", radius: 9, pos: [0, 9, 0])`), [['floor'], ['floor'], true])
    assert.deepEqual(aside(`mesh("box", id: "inside", size: [-9, -9, 9])`), [[], [], true])
    // Nothing that could shadow another point: no map.
    assert.deepEqual(aside(floor), [['floor'], [], false])
    assert.deepEqual(aside(`${floor}, mesh("box", id: "slab", size: [12, 1, 12], pos: [-30, 0.5, 0])`), [['floor', 'slab'], [], false])
    assert.deepEqual(aside('mesh("sphere", id: "ball")'), [[], [], true])
})

test('only the longest flat meshes are candidates, sixteen at most', () => {
    const tiles = Array.from({ length: 17 }, (_, i) => plane(`tile${i}`, 2, `, pos: [${i * 2}, 0, 0]`)).join(', ')
    assert.equal(fits(`${SUN}, ${tiles}, ${GROUP}`)[0].aside.length, 16)
    const lengths = [20, 10, 9.9].map(size => fits(`${SUN}, ${plane('floor', 20)}, ${plane('other', size, ', pos: [40, 0, 0]')}, ${GROUP}`)[0].aside)
    assert.deepEqual(lengths, [['floor', 'other'], ['floor', 'other'], ['floor']])
})

test('meshes that touch count as clear, and only a mesh that shadows nothing is left out of the map', () => {
    // The strip lies three steps of a 32-bit number above the receiver.
    const strip = 'mesh("plane", id: "strip", width: 1000, height: 0.125, pos: [0, 1000.00018310546875, 0])'
    const [{ aside, idle }] = fits(`light(shadow: true, dir: [0, -1, 0]), ${plane('receiver', 0.25, ', pos: [0, 1000, 0]')}, ${strip}`)
    assert.deepEqual([aside, idle], [['strip'], []])
    // Two floors that rounding lets overlap both stay out of the square.
    const seam = fits(`light(shadow: true, dir: [-1, -1, 0]), ${plane('a', 20)}, ${plane('b', 20, ', pos: [20, 0.0000001, 0]')}, ${GROUP}`)[0]
    assert.deepEqual(seam.aside, ['a', 'b'])
    // So do two tiles of one tilted plane, however it is turned.
    for (let turn = 0; turn < 360; turn += 3) {
        const tiles = `group(rot: [${turn % 40}, ${turn}, ${turn % 33}], pos: [0.1, -3, 0.2], ${plane('a', 9, ', pos: [0.3, 0.1, 0]')}, ${plane('b', 9, ', pos: [9.3, 0.1, 0]')})`
        const [{ aside: out }] = fits(`${SUN}, ${tiles}, ${GROUP}`)
        assert.ok(out.length === 2 || out.length === 0, `turned by ${turn}: ${out}`)
    }
})

test('a map keeps its grid while a caster moves a little, and grows in steps of 9 percent', () => {
    const at = x => fits(`${SUN}, ${plane('floor', 400)}, ${GROUP}, mesh("box", id: "kite", size: [0.3, 0.3, 0.3], pos: [${x}, 2, 0])`)[0].view
    const sizes = Array.from({ length: 400 }, (_, i) => at(2 + i * 0.05).half)
    const steps = sizes.slice(1).map((half, i) => half / sizes[i]).filter(ratio => ratio !== 1)
    assert.ok(steps.length > 5 && steps.length < 40, `${steps.length} steps`)
    assert.ok(steps.every(ratio => Math.abs(ratio - 2 ** (1 / 8)) < 1e-9), String(steps))
    const [a, b] = [at(1.2), at(1.2004)]
    assert.deepEqual([b.half, ...b.middle], [a.half, ...a.middle])
})

test('a texel is never finer than the vertices of the scene', () => {
    const texel = x => fits(`${SUN}, mesh("sphere", id: "speck", radius: 0.001, pos: [${x}, 0, 0])`)[0].view.texel
    assert.ok(texel(0) < 2e-6, String(texel(0)))
    assert.ok(texel(100000) >= 100000 * 2 ** -21, String(texel(100000)))
    const [{ view }] = fits(`${SUN}, mesh("sphere", id: "gone", scale: [0, 0, 0])`)
    assert.ok([view.half, view.range, view.near, ...view.middle].every(Number.isFinite) && view.half > 0)
})

test('two lights with a shadow each have a fit of their own, and a parent turns the light', () => {
    const both = fits(`${SUN}, group(rot: [0, 90, 0], ${SUN}), ${plane('floor', 10)}, ${GROUP}`)
    assert.equal(both.length, MAX_SHADOWED_LIGHTS)
    const [a, b] = both.map(({ view }) => view.forward)
    ;[a[2], a[1], -a[0]].forEach((v, i) => assert.ok(Math.abs(v - b[i]) < 1e-6, `${a} ${b}`))
})

test('the lighting shader changes only for a scene with a shadowed light', () => {
    const config = new GBufferConfig(64, 64)
    for (const lang of ['glsl', 'wgsl']) for (const gi of [false, true]) {
        const plain = config.getDeferredLightingShader(lang, 2, gi)
        assert.equal(config.getDeferredLightingShader(lang, 2, gi, false), plain)
        assert.doesNotMatch(plain, /shadow/i)
        const shadowed = config.getDeferredLightingShader(lang, 2, gi, true)
        assert.match(shadowed, /u_shadowLights/)
        // One light is multiplied by one share.
        assert.equal((shadowed.match(/shadowShare\.y/g) ?? []).length, 1)
    }
})

test('a tile needs no overlap for a shadowed light, because a pixel reads nothing beside it', () => {
    assert.equal(computeProgramOverlap(program(`${SUN}, ${BOX}`)).overlap, 0)
    for (const lang of ['glsl', 'wgsl']) {
        const reads = new GBufferConfig(64, 64).getDeferredLightingShader(lang, 1, false, true).match(/(?:texelFetch|textureLoad)\(u_depth[^\n]*/g)
        assert.equal(reads.length, 1, reads.join())
        assert.match(reads[0], /ivec2\(v_texCoord \*|vec2i\(gbufferUV \*/)
    }
})

test('the programs of a G-buffer read the maps only for a scene with a shadowed light', () => {
    const config = new GBufferConfig(64, 64)
    for (const lang of ['glsl', 'wgsl']) {
        for (const [vertex, fragment] of [
            [shadows => config.getMeshVertexShader(lang, shadows), shadows => config.getMeshFragmentShader(lang, shadows)],
            [shadows => config.getInstancedMeshVertexShader(lang, shadows), shadows => config.getInstancedMeshFragmentShader(lang, shadows)],
            [() => '', shadows => lang === 'wgsl' ? volumeFragmentWGSL({ shadows }) : volumeFragmentGLSL({ shadows })]
        ]) {
            assert.equal(vertex(false), vertex())
            assert.equal(fragment(false), fragment())
            assert.doesNotMatch(vertex() + fragment(), /shadow|v_facet/)
            assert.equal((fragment(true).match(/u_shadowTexture[01](?=[;:])/g) ?? []).length, 2)
            assert.match(fragment(true), lang === 'wgsl' ? /depth: vec2f/ : /out vec2 gDepth/)
            if (vertex()) assert.match(vertex(true), /v_facet = facetNormal\(/)
            // Every binding of a program has a number of its own.
            const numbers = [...(vertex(true) + fragment(true)).matchAll(/@binding\((\d+)\)/g)].map(match => match[1])
            assert.equal(new Set(numbers).size, numbers.length, numbers.join())
        }
    }
})

test('shadow samplers require a consecutive range of binding numbers', () => {
    for (const first of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER, 0xfffffffe]) {
        assert.throws(() => shadowReadingWGSL(first), RangeError)
    }
    const ids = [...shadowReadingWGSL(0).matchAll(/@binding\((\d+)\)/g)].map(m => Number(m[1]))
    assert.deepEqual(ids, [0, 1, 2])
})

test('the number beside a depth holds the share of as many lights as can cast shadows', () => {
    // The steps of a share in the shaders, and what a 32-bit float holds exactly.
    const text = new GBufferConfig(8, 8).getMeshFragmentShader('glsl', true)
    const steps = Number(/share \* (\d+)\.0 \+ 0\.5/.exec(text)[1])
    assert.equal((steps + 1) ** MAX_SHADOWED_LIGHTS, 2 ** 24)
    for (const pair of [[0, 0], [steps, 0], [0, steps], [steps, steps], [1, steps - 1], [2047, 2048]]) {
        const held = Math.fround(pair[0] + pair[1] * (steps + 1))
        const second = Math.floor(held / (steps + 1))
        assert.deepEqual([held - second * (steps + 1), second], pair)
    }
})

test('volume shaders ignore buffer views without reading pass options', () => {
    for (const build of [volumeFragmentGLSL, volumeFragmentWGSL]) {
        const regular = build()
        for (const view of [new Float32Array(1), new DataView(new ArrayBuffer(4))]) {
            Object.defineProperty(view, 'depthOnly', { get() { throw new Error('read depthOnly') } })
            view.shadows = true
            assert.equal(build(view), regular)
            structuredClone(view.buffer, { transfer: [view.buffer] })
            assert.equal(build(view), regular)
        }
    }
})

test('a caster writes how far it lies before the end of the range, and nothing else', () => {
    // So an empty texel, which holds 0, lies at the end of the range.
    for (const lang of ['glsl', 'wgsl']) {
        assert.match(shadowDepthShader(lang), /1\.0 - (gl_FragCoord|position)\.z/)
        assert.match(shadowDepthShader(lang), /(dFdx|dpdx)\(depth\), (dFdy|dpdy)\(depth\)/)
        assert.match(lang === 'wgsl' ? volumeFragmentWGSL({ depthOnly: true }) : volumeFragmentGLSL({ depthOnly: true }), /1\.0 - depth/)
    }
    assert.equal((volumeFragmentGLSL({ depthOnly: true }).match(/layout\(location = \d\) out/g) ?? []).length, 1)
    assert.doesNotMatch(volumeFragmentWGSL({ depthOnly: true }), /@location\([1-3]\) \w+: vec4f,/)
    assert.equal((volumeFragmentGLSL().match(/layout\(location = \d\) out/g) ?? []).length, 4)
    assert.equal(SHADOW_MAP_SIZE, 2048)
})

function makeShadowBackend(lang) {
    return {
        type: lang === 'wgsl' ? 'webgpu' : 'webgl2',
        device: lang === 'wgsl' ? {} : undefined,
        textures: new Map(),
        programs: new Map(),
        passes: [],
        compiled: 0,
        compiledIds: [],
        released: new Set(),
        createdTextures: 0,
        destroyedTextures: 0,
        createTexture(id, spec) {
            this.createdTextures++
            this.textures.set(id, { id, width: spec?.width ?? 64, height: spec?.height ?? 64, format: spec?.format ?? 'rgba16f' })
        },
        destroyTexture(id) {
            if (this.textures.delete(id)) this.destroyedTextures++
        },
        clearTexture() {},
        uploadMeshData(id) {
            for (const part of ['positions', 'normals', 'uvs']) this.createTexture(`global_${id}_${part}`, { width: 8, height: 8, format: 'rgba32f' })
            return { success: true }
        },
        uploadDataTexture(id, data, width, height) {
            if (!this.textures.has(id)) this.createTexture(id, { width, height, format: 'rgba32f' })
        },
        async compileProgram(id, spec) {
            const program = { id, vertex: spec.vertex ?? spec.vertexWGSL, fragment: spec.fragment }
            this.compiled++
            this.compiledIds.push(id)
            if (this.programs.has(id)) this.releaseProgram(this.programs.get(id))
            this.programs.set(id, program)
            return program
        },
        releaseProgram(program) {
            assert.equal(this.released.has(program), false, `program ${program?.id} released more than once`)
            this.released.add(program)
        },
        executePasses(passes, state) {
            for (const pass of passes) this.executePass(pass, state)
        },
        executePass(pass) {
            assert.ok(this.programs.has(pass.program), `${pass.id} draws with uncompiled ${pass.program}`)
            this.passes.push({
                id: pass.id,
                program: pass.program,
                shadowLights: pass.uniforms?.u_shadowLights ? [...pass.uniforms.u_shadowLights] : null,
                lightUniforms: Object.fromEntries(
                    Object.entries(pass.uniforms || {}).filter(([k]) => k.startsWith('u_lights['))
                )
            })
        },
        beginFrame() {},
        endFrame() {},
        abortFrame() {}
    }
}

const shadowLightingIds = backend =>
    [...backend.programs.keys()].filter(id => id.split('@')[0] === 'scene_shadow_lighting')

const shadowNumLightsOf = (backend, programId, lang) => {
    const spec = backend.programs.get(programId)
    assert.ok(spec, `${lang} shadow lighting program ${programId} must be live in backend.programs`)
    const match = /NUM_LIGHTS(?:: u32 =)? (\d+)/.exec(spec.fragment)
    assert.ok(match, `${lang} shadow lighting shader must declare NUM_LIGHTS`)
    return Number(match[1])
}

const shadowedTreeForCount = (count, { shadowedCount = 1, extra = '' } = {}) => {
    const lightDecls = Array.from({ length: count }, (_, i) => {
        if (i < shadowedCount) {
            const dir = i === 0 ? '[-1, -2, -1]' : '[1, -2, -1]'
            return `light(type: "directional", dir: ${dir}, intensity: ${count + 0.5 + i}, shadow: true)`
        }
        return `light(type: "point", pos: [${i}, 2, 1], intensity: ${i + 1})`
    })
    const args = [extra, 'ssao: 0, reflections: 0', ...lightDecls, 'mesh("box", pos: [0, 1, 0])', 'mesh("plane", width: 20, height: 20)'].filter(Boolean).join(', ')
    return SceneTree.fromIR(compileScene(compile(`search synth\nscene(${args}).write(o0)\nrender(o0)\n`)))
}

test('shadow lighting programs stay cached across alternating shadowed light counts', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        const compiled = compileScenes(compile([
            'search synth',
            'scene(ssao: 0, reflections: 0, light(type: "directional", dir: [-1, -2, -1], intensity: 1.5, shadow: true), mesh("box", pos: [0, 1, 0]), mesh("plane", width: 20, height: 20)).write(o1)',
            'scene(ssao: 0, reflections: 0, light(type: "directional", dir: [-1, -2, -1], intensity: 2, shadow: true), light(type: "directional", dir: [1, -2, -1], intensity: 3.5, shadow: true), mesh("sphere", pos: [0, 1, 0]), mesh("plane", width: 20, height: 20)).write(o2)',
            'scene(ssao: 0, reflections: 0, light(type: "directional", dir: [-1, -2, -1], intensity: 4, shadow: true), light(type: "point", pos: [1, 2, 1], intensity: 5), light(type: "point", pos: [-1, 2, 1], intensity: 6), mesh("box", pos: [0, 1, 0]), mesh("plane", width: 20, height: 20)).write(o0)',
            'render(o0)'
        ].join('\n')))
        const s1 = SceneTree.fromIR(compiled[0].ir)
        const s2 = SceneTree.fromIR(compiled[1].ir)
        const s3 = SceneTree.fromIR(compiled[2].ir)
        const s2Mixed = shadowedTreeForCount(2, { shadowedCount: 1 })

        const backend = makeShadowBackend(lang)
        backend.textures.set('scene_color', { id: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(32, 32)

        const drawAndInspect = async (tree, elapsed) => {
            backend.passes.length = 0
            const compiledBefore = backend.compiled
            const releasedBefore = backend.released.size
            const revBefore = renderer._programRevision
            await renderer.render(tree, { elapsed }, 'scene_color')
            const lit = backend.passes.find(p => p.id === 'scene_lighting')
            assert.ok(lit, `${lang} draw must execute scene_lighting`)
            return {
                compiledDelta: backend.compiled - compiledBefore,
                releasedDelta: backend.released.size - releasedBefore,
                revDelta: renderer._programRevision - revBefore,
                program: lit.program,
                numLights: shadowNumLightsOf(backend, lit.program, lang),
                shadowLights: lit.shadowLights,
                lightUniforms: lit.lightUniforms
            }
        }

        const r1 = await drawAndInspect(s1, 0)
        assert.equal(r1.numLights, 1)
        assert.deepEqual(r1.shadowLights, [0, -1])
        assert.equal(r1.lightUniforms['u_lights[0].intensity'], 1.5)
        assert.equal('u_lights[1].intensity' in r1.lightUniforms, false)

        const r2 = await drawAndInspect(s2, 0)
        assert.equal(r2.numLights, 2)
        assert.notEqual(r2.program, r1.program)
        assert.deepEqual(r2.shadowLights, [0, 1])
        assert.equal(r2.lightUniforms['u_lights[0].intensity'], 2)
        assert.equal(r2.lightUniforms['u_lights[1].intensity'], 3.5)
        assert.equal('u_lights[2].intensity' in r2.lightUniforms, false)

        const r2Mixed = await drawAndInspect(s2Mixed, 0)
        assert.equal(r2Mixed.compiledDelta, 0, `${lang} mixed shadowed+plain light tree reuses cached count`)
        assert.equal(r2Mixed.releasedDelta, 0)
        assert.equal(r2Mixed.revDelta, 0)
        assert.equal(r2Mixed.program, r2.program)
        assert.deepEqual(r2Mixed.shadowLights, [0, -1])

        const r3 = await drawAndInspect(s3, 0)
        assert.equal(r3.numLights, 3)
        assert.deepEqual(r3.shadowLights, [0, -1])
        assert.equal(r3.lightUniforms['u_lights[0].intensity'], 4)
        assert.equal(r3.lightUniforms['u_lights[1].intensity'], 5)
        assert.equal(r3.lightUniforms['u_lights[2].intensity'], 6)

        assert.equal(shadowLightingIds(backend).length, 3, `${lang} retains one shadow lighting shader per active count`)
        const warm = {
            compiled: backend.compiled,
            released: backend.released.size,
            rev: renderer._programRevision,
            createdTextures: backend.createdTextures,
            destroyedTextures: backend.destroyedTextures
        }

        // Steady-state alternation in forward and reverse orders: zero compiles, zero releases, zero revision bumps.
        for (const [frame, order] of [[1, [s1, s2, s3]], [2, [s3, s2, s1]], [3, [s2, s1, s2, s1]]]) {
            for (const tree of order) {
                const res = await drawAndInspect(tree, frame)
                assert.equal(res.compiledDelta, 0, `${lang} frame ${frame} compiles nothing`)
                assert.equal(res.releasedDelta, 0, `${lang} frame ${frame} releases nothing`)
                assert.equal(res.revDelta, 0, `${lang} frame ${frame} keeps revision stable`)
                if (tree === s1) {
                    assert.equal(res.program, r1.program)
                    assert.deepEqual(res.shadowLights, [0, -1])
                    assert.equal(res.lightUniforms['u_lights[0].intensity'], 1.5)
                    assert.equal('u_lights[1].intensity' in res.lightUniforms, false)
                } else if (tree === s2) {
                    assert.equal(res.program, r2.program)
                    assert.deepEqual(res.shadowLights, [0, 1])
                    assert.equal(res.lightUniforms['u_lights[1].intensity'], 3.5)
                    assert.equal('u_lights[2].intensity' in res.lightUniforms, false)
                } else {
                    assert.equal(res.program, r3.program)
                    assert.deepEqual(res.shadowLights, [0, -1])
                    assert.equal(res.lightUniforms['u_lights[2].intensity'], 6)
                }
            }
        }
        assert.deepEqual({
            compiled: backend.compiled,
            released: backend.released.size,
            rev: renderer._programRevision,
            createdTextures: backend.createdTextures,
            destroyedTextures: backend.destroyedTextures
        }, warm, `${lang} alternating shadowed counts perform zero resource churn`)

        renderer.dispose()
        assert.equal(backend.programs.size, 0)
        assert.deepEqual([...backend.textures.keys()], ['scene_color'])
        assert.equal(backend.released.size, backend.compiled, `${lang} dispose releases every compiled program once`)
    }
})

function shadowBatch(renderer, shadows, counts) {
    const batch = { specs: new Map(), accept: [], extend: [] }
    for (const lightCount of counts) {
        shadows.plan(renderer.gbufferConfig, { lightCount, meshes: true }, batch)
    }
    return batch
}

test('shadow release visits every map and program once even when cleanup throws', async () => {
    const backend = makeShadowBackend('glsl')
    const renderer = new SceneRenderer(backend, null)
    await renderer.initialize(32, 32)
    const shadows = new ShadowRenderer(backend, 'glsl')
    const batch = shadowBatch(renderer, shadows, [1, 2])
    const staged = await renderer._stage(batch)
    staged.install()
    shadows.count = 2
    shadows.allocate()

    const destroyed = []
    const released = []
    const failure = new Error('first map cleanup failed')
    const destroy = backend.destroyTexture.bind(backend)
    backend.destroyTexture = id => {
        destroyed.push(id)
        destroy(id)
        if (destroyed.length === 1) throw failure
    }
    const release = id => {
        released.push(id)
        renderer._releaseProgram(id)
        if (released.length === 1) throw new Error('lighting cleanup failed')
    }
    assert.throws(() => shadows.release(release), error => error === failure)
    assert.equal(shadows.count, 0)
    assert.equal(shadows.lightingProgram, null)
    shadows.release(release)
    assert.equal(destroyed.length, 2)
    assert.equal(new Set(destroyed).size, 2)
    assert.deepEqual(released.sort(), [...batch.specs.keys()].sort())
    renderer.dispose()
    assert.equal(backend.released.size, backend.compiled)
})

test('a shadow batch prepares shared casters, receivers and lighting once per variant', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        const backend = makeShadowBackend(lang)
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(32, 32)
        const shadows = new ShadowRenderer(backend, lang)
        const single = shadowBatch(renderer, shadows, [2])
        const pair = shadowBatch(renderer, shadows, [2, 2])
        assert.equal(pair.specs.size, 3)
        assert.equal(pair.accept.length, single.accept.length)
        const staged = await renderer._stage(pair)
        staged.discard()
        assert.equal(shadows.lightingProgram, null)
        assert.equal(shadowLightingIds(backend).length, 0)

        const cold = shadowBatch(renderer, shadows, [0, 2, 1, 2])
        assert.equal(cold.specs.size, 4)
        const programs = await renderer._stage(cold)
        programs.install()
        assert.equal(shadowLightingIds(backend).length, 2)
        const warm = shadowBatch(renderer, shadows, [1, 2])
        assert.equal(warm.specs.size, 0)
        assert.equal(warm.accept.length, 0)
        shadows.release(id => renderer._releaseProgram(id))
        renderer.dispose()
        assert.equal(backend.released.size, backend.compiled)
    }
})

test('a shadow batch reserves its live lighting before eviction in either order', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        for (const counts of [[1, 9], [9, 1]]) {
            const backend = makeShadowBackend(lang)
            backend.textures.set('scene_color', { id: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
            const renderer = new SceneRenderer(backend, null)
            await renderer.initialize(32, 32)
            const draw = n => renderer.render(shadowedTreeForCount(n), { elapsed: 0 }, 'scene_color')
            for (let n = 1; n <= 8; n++) await draw(n)
            const shadows = renderer._shadows
            const plan = values => shadowBatch(renderer, shadows, values)
            const live = [...shadows._lightingPrograms]
            const selected = shadows.lightingProgram
            assert.throws(() => plan([1, 2, 3, 4, 5, 6, 7, 8, 9]), /shadow lighting.*limit/)
            const discarded = await renderer._stage(plan(counts))
            discarded.discard()
            const compile = backend.compileProgram
            backend.compileProgram = async (id, spec) => {
                if (shadowLightingIds(backend).length > 8) throw new Error('second lighting build failed')
                return compile.call(backend, id, spec)
            }
            await assert.rejects(renderer._stage(plan([...counts, 10])), /second lighting build failed/)
            backend.compileProgram = compile
            assert.deepEqual([...shadows._lightingPrograms], live)
            assert.equal(shadows.lightingProgram, selected)
            assert.equal(shadowLightingIds(backend).length, 8)

            const staged = await renderer._stage(plan(counts))
            staged.install()
            assert.equal(backend.programs.get(live[0][1].id), live[0][1].program)
            assert.ok(backend.released.has(live[1][1].program))
            const compiled = backend.compiled
            const revision = renderer._programRevision
            for (const n of counts) {
                await draw(n)
                assert.equal(shadowNumLightsOf(backend, shadows.lightingProgram, lang), n)
            }
            assert.equal(backend.compiled, compiled)
            assert.equal(renderer._programRevision, revision)
            const id = live[0][1].id
            const foreign = { id }
            backend.programs.set(id, foreign)
            const repair = plan([1, 9, 1])
            assert.equal(repair.specs.size, 1)
            const replacement = await renderer._stage(repair)
            replacement.install()
            assert.ok(shadows._hasLightingProgram(1))
            renderer.dispose()
            assert.equal(backend.programs.get(id), foreign)
            assert.equal(backend.released.has(foreign), false)
            assert.equal(backend.released.size, backend.compiled - 1)
        }
    }
})

test('shadow lighting cache enforces bounded LRU eviction and handles live invalidation', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        const backend = makeShadowBackend(lang)
        backend.textures.set('scene_color', { id: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(32, 32)

        const drawCount = async (count, elapsed) => {
            backend.passes.length = 0
            const compiledBefore = backend.compiled
            const revBefore = renderer._programRevision
            await renderer.render(shadowedTreeForCount(count), { elapsed }, 'scene_color')
            const lit = backend.passes.find(p => p.id === 'scene_lighting')
            return {
                compiledDelta: backend.compiled - compiledBefore,
                revDelta: renderer._programRevision - revBefore,
                program: lit.program,
                numLights: shadowNumLightsOf(backend, lit.program, lang)
            }
        }

        const warmed = new Map()
        for (let n = 1; n <= 8; n++) {
            const res = await drawCount(n, 0)
            assert.equal(res.numLights, n)
            warmed.set(n, res.program)
        }
        assert.equal(shadowLightingIds(backend).length, 8, `${lang} caches distinct shadow lighting counts up to bound`)

        // Promote count 1 above oldest remaining count 2.
        const hit1 = await drawCount(1, 1)
        assert.equal(hit1.compiledDelta, 0)
        assert.equal(hit1.revDelta, 0)
        assert.equal(hit1.program, warmed.get(1))

        const evictedId = warmed.get(2)
        const evictedHandle = backend.programs.get(evictedId)
        assert.ok(evictedHandle)

        // Count 9 evicts least-recently-used count 2 while keeping promoted count 1 resident.
        const r9 = await drawCount(9, 2)
        assert.equal(r9.compiledDelta, 1)
        assert.equal(r9.numLights, 9)
        assert.equal(shadowLightingIds(backend).length, 8, `${lang} cache stays bounded at cap after eviction`)
        assert.equal(backend.programs.has(evictedId), false, `${lang} evicted program removed from backend.programs`)
        assert.equal(backend.released.has(evictedHandle), true, `${lang} evicted program released`)
        assert.equal(backend.programs.has(warmed.get(1)), true, `${lang} promoted count stays resident`)
        assert.equal((await drawCount(1, 3)).compiledDelta, 0)

        // Live backend deletion forces clean recompile of that count without disturbing other cached entries.
        const count3Id = warmed.get(3)
        const count3Handle = backend.programs.get(count3Id)
        backend.programs.delete(count3Id)
        const recompiled3 = await drawCount(3, 4)
        assert.equal(recompiled3.compiledDelta, 1, `${lang} deleted backend entry recompiles cleanly`)
        assert.notEqual(recompiled3.program, count3Id)
        assert.equal(recompiled3.numLights, 3)
        assert.equal(shadowLightingIds(backend).length, 8)
        assert.equal(backend.released.has(count3Handle), false)

        // Live backend replacement with a foreign handle forces recompile without releasing or deleting the foreign handle.
        const count4Id = warmed.get(4)
        const count4Handle = backend.programs.get(count4Id)
        const foreignHandle = { id: count4Id, foreign: true }
        backend.programs.set(count4Id, foreignHandle)
        const recompiled4 = await drawCount(4, 5)
        assert.equal(recompiled4.compiledDelta, 1, `${lang} replaced backend entry recompiles cleanly`)
        assert.notEqual(recompiled4.program, count4Id)
        assert.equal(backend.programs.get(count4Id), foreignHandle, `${lang} foreign program handle untouched`)
        assert.equal(backend.released.has(foreignHandle), false, `${lang} foreign program handle never released`)
        assert.equal(backend.released.has(count4Handle), false)

        // Foreign handle at a cached key also survives dispose() untouched.
        const count5Id = warmed.get(5)
        const count5Handle = backend.programs.get(count5Id)
        const foreignAtDispose = { id: count5Id, foreign: true }
        backend.programs.set(count5Id, foreignAtDispose)

        backend.programs.delete(count4Id)
        renderer.dispose()
        assert.deepEqual([...backend.programs.keys()], [count5Id])
        assert.equal(backend.programs.get(count5Id), foreignAtDispose)
        assert.equal(backend.released.has(foreignHandle), false)
        assert.equal(backend.released.has(foreignAtDispose), false)
        assert.equal(backend.released.has(count5Handle), false)
        assert.equal(backend.released.size, backend.compiled - 3, `${lang} dispose releases every still-owned compiled program once`)
    }
})

test('failed, discarded, and stale prepare() leave cached shadow lighting programs intact', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        const backend = makeShadowBackend(lang)
        backend.textures.set('scene_color', { id: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(32, 32)

        for (let n = 1; n <= 8; n++) {
            await renderer.render(shadowedTreeForCount(n), { elapsed: 0 }, 'scene_color')
        }
        const liveIds = new Set(shadowLightingIds(backend))
        const liveActive = renderer._shadows.lightingProgram
        assert.ok(liveActive && backend.programs.has(liveActive))

        const tree10 = shadowedTreeForCount(10)
        const origCompile = backend.compileProgram.bind(backend)
        backend.compileProgram = async (id, spec) => {
            if (id.split('@')[0] === 'scene_shadow_lighting') throw new Error('shadow lighting compile failure')
            return origCompile(id, spec)
        }
        await assert.rejects(() => renderer.prepare(tree10, [], false), /shadow lighting compile failure/)
        backend.compileProgram = origCompile
        assert.deepEqual(new Set(shadowLightingIds(backend)), liveIds, `${lang} failed prepare preserves live cache`)
        assert.equal(renderer._shadows.lightingProgram, liveActive)

        const discarded = await renderer.prepare(tree10, [], false)
        assert.equal(discarded.current(), true)
        discarded.discard()
        assert.deepEqual(new Set(shadowLightingIds(backend)), liveIds, `${lang} discarded prepare preserves live cache`)
        assert.equal(renderer._shadows.lightingProgram, liveActive)

        const stale = await renderer.prepare(tree10, [], false)
        await renderer.render(shadowedTreeForCount(11), { elapsed: 1 }, 'scene_color')
        const live11 = renderer._shadows.lightingProgram
        assert.equal(stale.current(), false, `${lang} live render marks earlier staged prepare stale`)
        stale.discard()
        assert.equal(backend.programs.has(live11), true, `${lang} stale discard leaves live program intact`)
        assert.equal(shadowLightingIds(backend).length, 8)

        renderer.dispose()
        assert.equal(backend.programs.size, 0)
        assert.equal(backend.released.size, backend.compiled)
    }
})

test('single-scene shadow lighting lifecycle: gi(), unshadowed release, and dispose', async () => {
    for (const lang of ['glsl', 'wgsl']) {
        const backend = makeShadowBackend(lang)
        backend.textures.set('scene_color', { id: 'scene_color', width: 32, height: 32, format: 'rgba16f' })
        const renderer = new SceneRenderer(backend, null)
        await renderer.initialize(32, 32)

        // Active gi() on a shadowed tree compiles no direct shadow lighting program.
        await renderer.render(shadowedTreeForCount(2, { extra: 'gi(mode: "screen")' }), { elapsed: 0 }, 'scene_color')
        assert.deepEqual(shadowLightingIds(backend), [], `${lang} active gi() compiles no shadow lighting program`)

        // Direct shadowed draws with multiple counts populate the cache; unshadowed draw releases every cached program.
        await renderer.render(shadowedTreeForCount(1), { elapsed: 1 }, 'scene_color')
        await renderer.render(shadowedTreeForCount(2), { elapsed: 1 }, 'scene_color')
        assert.equal(shadowLightingIds(backend).length, 2)

        const plainTree = SceneTree.fromIR(compileScene(compile('search synth\nscene(ssao: 0, reflections: 0, light(type: "directional", dir: [-1, -2, -1]), mesh("box")).write(o0)\nrender(o0)\n')))
        await renderer.render(plainTree, { elapsed: 2 }, 'scene_color')
        assert.deepEqual(shadowLightingIds(backend), [], `${lang} unshadowed transition releases all cached shadow lighting programs`)
        assert.equal([...backend.textures.keys()].filter(id => id.startsWith('scene_shadow_')).length, 0)

        await renderer.render(shadowedTreeForCount(1, { extra: 'gi(intensity: 0)' }), { elapsed: 3 }, 'scene_color')
        assert.equal(shadowLightingIds(backend).length, 1, `${lang} idle gi(intensity: 0) uses shadow lighting cleanly`)

        renderer.dispose()
        assert.equal(backend.programs.size, 0)
        assert.deepEqual([...backend.textures.keys()], ['scene_color'])
        assert.equal(backend.released.size, backend.compiled, `${lang} dispose releases every compiled program once`)
    }
})
