import assert from 'node:assert/strict'
import test from 'node:test'

import { compile } from '../src/lang/index.js'
import { unparse } from '../src/lang/unparser.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { MeshRenderer } from '../src/rendering/mesh-renderer.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { CasterBoxes, SHADOW_MAP_SIZE, ShadowView } from '../src/rendering/shadow-fit.js'
import { ShadowRenderer } from '../src/rendering/shadow-renderer.js'
import { shadowDepthShader } from '../src/rendering/shadow-shaders.js'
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
