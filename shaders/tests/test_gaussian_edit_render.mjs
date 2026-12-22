import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { camera, drawOrder, sample } from './helpers/gaussian-oracle.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const program = `search synth, render
seed 42
solid(color: #ffffff).pointsEmit(_id: "emit", stateSize: x64, layout: center).pointsBillboardRender(blendMode: alpha).write(o0)
scene(group(id: "focus", pos: [0, 0, -2])).write(o1)
render(o0)`
const moved = [0.125, -0.0625, -2.25]
const points = [
    { center: [0, 0, -2], scale: [0.25, 0.125, 0.0625], rotation: [0, 0, 1, 2],
        color: [1, 0, 0, 0.5], id: [0, 7, 1, 9] },
    { center: [0, 0, -3], scale: [0.25, 0.25, 0.25], rotation: [0, 0, 0, 1],
        color: [0, 0, 1, 0.5], id: [0, 7, 0, 9] },
]

async function exercise({ backend, program, points, moved, camera }) {
    const nm = await import('/shaders/src/index.js')
    const { check, checkLive, trackHandles, read } = await import('/shaders/tests/helpers/gaussian-render.mjs')
    const renderer = new nm.CanvasRenderer({
        canvas: document.createElement('canvas'), width: 64, height: 64,
        basePath: location.origin, useBundles: true, bundlePath: location.origin + '/effects', preferWebGPU: backend === 'webgpu',
        onError: error => console.error(error.message ?? String(error))
    })
    try {
        await renderer.loadManifest()
        await renderer.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsBillboardRender'])
        await renderer.compile(program)
        renderer.stop()
        const pipeline = renderer.pipeline
        const gpu = pipeline.backend
        check(gpu.getName().toLowerCase() === backend && pipeline.hasSimulation, 'expected live ' + backend)
        gpu.device?.addEventListener('uncapturederror', event => console.error(event.error.message))
        gpu.device?.pushErrorScope('validation')
        await renderer.render(0)
        await renderer.render(0.01)
        const pipelineBytes = nm.measurePipelineBytes(pipeline).totalBytes
        const tracker = trackHandles(gpu)
        const resource = renderer.attachPointResource({
            objectId: 7, customAttributes: [{ name: 'tag', format: 'rgba8', defaultValue: [0, 0, 0, 0] }],
        })
        await resource.convertToGaussians()
        await resource.writeSlots(points.map(({ center, scale, rotation, color, id }, i) => ({
            slot: i ? 0 : 65, xyz: [...center, 1], vel: [i + 1, 2, -3, 4],
            scale: [...scale, 0], rotation, linearColor: color, custom: { tag: [15, i, 77, 255] },
            objectId: id[1], birthId: id[2] * 16777216 + id[3],
        })), { clearUnlisted: true })
        const identity = { objectId: 7, birthId: 16777225 }
        const { budget } = resource
        const midi = new nm.MidiState(), audio = new nm.AudioState()
        midi.handleMessage([0x90, 60, 100])
        audio.setBands(0.25, 0.5, 0.75)
        pipeline.setMidiState(midi)
        pipeline.setAudioState(audio)
        const state = () => JSON.stringify([pipeline.clock.stepsSinceStart, pipeline.clock.lastStep,
            midi.getChannel(1), [...midi.getChannel(1).heldNotes], midi.noteGrid, audio])
        const frozen = state()
        check(pipeline.clock.stepsSinceStart > 0, 'fixture must be running')
        const markEdit = pipeline.clock.markEdit, updateGrid = midi.updateNoteGrid
        pipeline.clock.markEdit = () => { throw new Error('advanced the simulation') }
        midi.updateNoteGrid = () => { throw new Error('consumed pending input') }
        const snapshot = async () => {
            const data = {}
            for (const key of Object.keys(resource.attributes)) data[key] = (await resource.readAttribute(key)).data
            return data
        }
        const original = await snapshot()
        const edited = program.replace('[0, 0, -2]', '[' + moved.join(', ') + ']')
        const same = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]))
        async function verify(center, source) {
            check(renderer.currentDsl === source && pipeline.graph.source === source, 'wrong authored source')
            check(renderer.pipeline === pipeline && state() === frozen, 'simulation or inputs changed')
            check(same(renderer.sceneTree.getById('focus').position, center), 'node differs')
            const attributes = await snapshot()
            for (const [key, data] of Object.entries(original)) {
                const expected = data.slice()
                if (key === 'xyz') expected.set(center, 65 * 4)
                check(same(attributes[key], expected), 'unexpected ' + key + ' change')
            }
        }
        const open = () => renderer.createGaussianEditor(resource, identity, 'focus')
        const primary = await open().createView()
        const size = { width: 65, height: 65 }
        const images = []
        const capture = async (output, view, size, center, localTransform) => {
            check(output.revision === resource.revision, 'view read stale revision')
            const raw = id => read(gpu, budget, id)
            const order = await raw(output.order)
            const centers = await raw(output.centers), conics = await raw(output.conics)
            const projected = []
            for (let i = 0; i < order.length; i += 4) {
                if (!order[i + 2]) continue
                const j = 4 * (order[i + 1] * resource.width + order[i])
                projected.push({
                    id: Array.from(original.ids.subarray(j, j + 4)),
                    center: Array.from(centers.subarray(j, j + 4)),
                    conic: Array.from(conics.subarray(j, j + 4)),
                })
            }
            const pixels = Array.from(await raw(output.texture))
            images.push({ view, size, center, localTransform, projected, pixels })
            return pixels
        }
        const draw = center => capture(primary.render(camera, size), camera, size, center)
        const baseline = await draw(points[0].center)
        let changed
        for (const route of ['controls', 'dsl', 'nodes', 'host']) {
            const editor = open()
            const { history } = editor
            if (route === 'controls') {
                const { defaultControlFactory } = await import('/demo/shaders/lib/control-factory.js')
                const picker = defaultControlFactory.createVector3dPicker({
                    value: points[0].center, min: -4, max: 4, step: 0.0625,
                })
                let commit
                picker.element.addEventListener('input', () => {
                    commit = editor.moveCenter(picker.getValue(), 'controls')
                })
                picker.setValue(moved)
                picker.element.querySelector('input').dispatchEvent(new Event('input', { bubbles: true }))
                await commit
            } else if (route === 'dsl') {
                await history.commit(edited, 'dsl')
            } else if (route === 'nodes') {
                const { SceneNode } = await import('/shaders/src/scene/node.js')
                const node = new SceneNode({ id: 'focus' })
                node.position = moved
                await editor.applyNode(node)
            } else {
                await editor.moveCenter(moved)
            }
            const [entry] = history.entries
            check(history.cursor === 1 && entry.route === route && entry.before === program && entry.after === edited, route)
            await verify(moved, edited)
            const pixels = await draw(moved)
            check(!same(pixels, baseline) && (!changed || same(pixels, changed)), route + ' pixels')
            changed = pixels
            await history.undo()
            await verify(points[0].center, program)
            check(same(await draw(points[0].center), baseline), 'undo pixels')
            await history.redo()
            await verify(moved, edited)
            check(same(await draw(moved), changed), 'redo pixels')
            await history.undo()
            const replay = open().history
            check(await replay.replay(history.entries) === 1, 'replay cursor')
            await verify(moved, edited)
            check(same(await draw(moved), changed), 'replay pixels')
            if (route !== 'host') await replay.undo()
        }
        const before = resource.revision
        const stale = renderer.createGaussianEditor(resource, { ...identity, birthId: 101 }, 'focus')
        for (const [editor, source] of [[stale, program], [open(), program.replace('seed 42', 'seed 43')]]) {
            let error
            try {
                await editor.history.commit(source, 'dsl')
            } catch (e) {
                error = e
            }
            check(editor === stale ? error?.code === 'POINT_IDENTITY_NOT_FOUND' :
                error?.message.includes('only change the selected group position'), 'wrong refusal')
            check(!editor.history.cursor && resource.revision === before, 'refused edit changed state')
            await verify(moved, edited)
        }
        if (gpu.device) {
            const editor = open()
            const staging = Math.ceil(resource.width * 16 / 256) * 256 * resource.height
            const peak = pipelineBytes + tracker.bytes + staging
            budget.setLimitBytes(peak - 1)
            let error
            try {
                await editor.history.commit(program, 'dsl')
            } catch (e) {
                error = e
            } finally {
                budget.setLimitBytes(Infinity)
            }
            check(error instanceof nm.GpuMemoryBudgetError && error.requiredBytes === peak, 'staging admission')
            check(!editor.history.cursor && resource.revision === before, 'refused readback changed state')
            await verify(moved, edited)
        }
        // Nonuniform stretch followed by a quarter-turn in the object frame.
        const transform = [0, 1.25, 0, 0, -0.75, 0, 0, 0, 0, 0, 1.125, 0, 0, 0, 0, 1]
        resource.setTransform(transform)
        await verify(moved, edited)
        const revision = resource.revision
        const front = primary.render(camera, size)
        const frontPixels = await capture(front, camera, size, moved, transform)
        check(!same(frontPixels, changed), 'object transform ignored')
        const secondary = await open().createView()
        const rear = { ...camera, pos: [0, 0, -5], target: [0, 0, 0] }
        const back = secondary.render(rear, size)
        const backPixels = await capture(back, rear, size, moved, transform)
        check(front.order !== back.order && !same(frontPixels, backPixels), 'cameras shared a sort or target')
        check(same(frontPixels, await capture(front, camera, size, moved, transform)), 'primary overwritten')
        primary.render(camera, size)
        check(same(backPixels, await capture(back, rear, size, moved, transform)), 'secondary overwritten')
        checkLive(budget, tracker)
        const breakdown = budget.breakdown().byCategory
        check(breakdown.order === 4 * resource.width * resource.height * 16, 'missing retained order')
        const live = tracker.bytes
        const handles = new Map(tracker.live)
        const resize = { width: 77, height: 51 }
        const required = pipelineBytes + live + 16 * resize.width * resize.height
        const allocations = tracker.allocations
        budget.setLimitBytes(required - 1)
        let refused
        try {
            secondary.render(rear, resize)
        } catch (e) {
            refused = e
        }
        check(refused instanceof nm.GpuMemoryBudgetError && refused.requiredBytes === required, 'budget refusal')
        check(tracker.allocations === allocations && tracker.bytes === live && tracker.live.size === handles.size &&
            [...handles.keys()].every(h => tracker.live.has(h)), 'refusal changed handles')
        budget.setLimitBytes(Infinity)
        checkLive(budget, tracker)
        check(same(backPixels, await capture(back, rear, size, moved, transform)), 'refusal lost image')
        const peaks = []
        for (const extra of [0, 1]) {
            const dimensions = extra ? size : resize
            tracker.resetPeak()
            budget.setLimitBytes(required + extra)
            const output = secondary.render(rear, dimensions)
            const peak = tracker.peak + pipelineBytes
            check(peak === required, 'overlap peak ' + peak + ' vs ' + required)
            peaks.push(peak)
            budget.setLimitBytes(Infinity)
            checkLive(budget, tracker)
            const image = await capture(output, rear, dimensions, moved, transform)
            if (extra) check(same(image, backPixels), 'resize round trip')
        }
        secondary.dispose()
        checkLive(budget, tracker)
        check(same(frontPixels, await capture(front, camera, size, moved, transform)), 'view removal')
        check(resource.revision === revision && same(resource.localTransform, transform), 'view changed revision or transform')
        await verify(moved, edited)
        pipeline.clock.markEdit = markEdit
        midi.updateNoteGrid = updateGrid
        const steps = pipeline.clock.stepsSinceStart
        await renderer.render(0.02)
        check(pipeline.clock.stepsSinceStart > steps, 'playback did not resume')
        const resumed = await snapshot()
        check(same(resumed.xyz.subarray(65 * 4, 65 * 4 + 3), moved), 'playback lost center')
        check(same(resumed.ids, original.ids), 'playback lost identity')
        await gpu.device?.queue.onSubmittedWorkDone()
        if (gpu.device) {
            const error = await gpu.device.popErrorScope()
            check(!error, error?.message)
        }
        if (gpu.gl) check(gpu.gl.getError() === gpu.gl.NO_ERROR, 'WebGL error')
        resource.dispose()
        check(budget.liveCount === 0, 'point allocations survived')
        await renderer.dispose()
        check(tracker.live.size === 0, 'surviving handles ' + [...tracker.live].map(([h, size]) => h.constructor.name + '/' + size))
        check(gpu.textures.size === 0, 'pipeline textures survived')
        return { images, evidence: { backend, breakdown, pipelineBytes, peaks, survivors: tracker.live.size } }
    } finally {
        await renderer.dispose()
    }
}

function checkOracle(images, backend) {
    let maxError = 0
    function near(a, b) {
        const delta = Math.abs(a - b)
        assert.ok(delta <= 1e-5, `${backend}: ${a} vs ${b}`)
        maxError = Math.max(maxError, delta)
    }
    for (const { view, size, center, localTransform, projected, pixels } of images) {
        const edited = [{ ...points[0], center }, points[1]]
        const order = drawOrder(edited, { view, size, backend, projection: 'perspective', localTransform })
        assert.deepEqual(projected.map(p => p.id), order.map(p => p.id))
        for (const [i, p] of order.entries()) {
            const m = Math.max(p.xx, p.yy)
            const det = (p.xx * p.yy - p.xy * p.xy) / (m * m)
            const conic = [p.yy / m / det, -p.xy / m / det, p.xx / m / det, m]
            for (const [j, value] of [p.x, p.y, p.depth, p.distance].entries()) {
                near(projected[i].center[j], value)
                near(projected[i].conic[j], conic[j])
            }
        }
        for (let y = 0; y < size.height; y++) {
            for (let x = 0; x < size.width; x++) {
                const rgba = sample(order, x, y, size)
                const i = 4 * ((size.height - 1 - y) * size.width + x)
                for (let c = 0; c < 4; c++) near(pixels[i + c], rgba[c])
            }
        }
    }
    return maxError
}

test('Gaussian center-routes, object-covariance, frozen-views and replacement-budget', async () => {
    const url = await acquireServer(0, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser()
        let previous
        for (const backend of ['webgl2', 'webgpu']) {
            const page = await browser.newPage()
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => {
                if (['error', 'warning'].includes(message.type())) errors.push(message.text())
            })
            try {
                await page.goto(url + '/shaders/tests/blank.html')
                const result = await page.evaluate(exercise, { backend, program, points, moved, camera })
                assert.equal(result.evidence.backend, backend)
                assert.deepEqual(errors, [])
                const maxError = checkOracle(result.images, backend)
                console.log({ ...result.evidence, maxError })
                if (previous) {
                    assert.equal(previous.length, result.images.length)
                    let worst = 0
                    for (const [i, { projected, pixels }] of result.images.entries()) {
                        assert.deepEqual(projected.map(p => p.id), previous[i].projected.map(p => p.id))
                        for (let j = 0; j < pixels.length; j++) worst = Math.max(worst, Math.abs(previous[i].pixels[j] - pixels[j]))
                    }
                    assert.ok(worst <= 1e-5, 'backend difference ' + worst)
                    console.log({ worst })
                }
                previous = result.images
            } finally {
                await page.close()
            }
        }
    } finally {
        if (browser) await browser.close()
        await releaseServer()
    }
})
