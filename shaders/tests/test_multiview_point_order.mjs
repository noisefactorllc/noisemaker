import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')

const dsl = `search synth, render
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)
solid(color: #ffffff).pointsEmit(stateSize: x64, layout: center).pointsBillboardRender(viewMode: perspective, blendMode: alpha, rotation: [0, 0, 0], translation: [0, 0, 0], pointSize: 32, shapeMode: square, depositOpacity: 100, density: 100, intensity: 0, inputIntensity: 0).write(o0)
render(o0)`

async function twoSlotDepth({ backend, program }) {
    const nm = await import('/shaders/src/index.js')
    const check = (value, detail) => { if (!value) throw new Error(backend + ': ' + detail) }
    const renderer = new nm.CanvasRenderer({
        canvas: document.querySelector('canvas'), width: 64, height: 64,
        basePath: location.origin, useBundles: true, bundlePath: location.origin + '/effects', preferWebGPU: backend === 'webgpu',
    })
    try {
        await renderer.loadManifest()
        await renderer.loadEffects(['synth/solid', 'render/pointsEmit', 'render/pointsBillboardRender'])
        await renderer.compile(program)
        renderer.stop()
        const p = renderer.pipeline
        const b = p.backend
        check(b.getName().toLowerCase() === backend, 'backend fallback')
        b.device?.pushErrorScope('validation')
        const midi = new nm.MidiState(), audio = new nm.AudioState()
        midi.handleMessage([0x90, 60, 100])
        audio.setBands(0.25, 0.5, 0.75)
        audio.setRaw(-0.5)
        p.setMidiState(midi)
        p.setAudioState(audio)
        await renderer.render(0)
        const points = renderer.attachPointResource()
        const { budget } = points
        const xyz = new Float32Array(64 * 64 * 4), rgba = new Uint8Array(xyz.length)
        xyz.set([0, 0, 20, 1])
        xyz.set([0, 0, -20, 1], xyz.length - 4)
        rgba.set([255, 0, 0, 255])
        rgba.set([0, 0, 255, 255], rgba.length - 4)
        const state = p.graph.stepStateKeys[points.ownerStep].state
        const texture = id => p.surfaces.get(p.parseGlobalName(id)).read
        await nm.writeRawRgbaTexture(b, texture(state.global_xyz), xyz)
        await nm.writeRawRgbaTexture(b, texture(state.global_rgba), rgba)
        await points.syncFromLegacyGpu({ assignIds: true })
        // Frozen playback preserves the old order and trail. Commit the primary
        // billboard passes and display blit for the injected slots at time zero.
        const start = p.graph.passes.findIndex(pass => pass.effectFunc === 'pointsBillboardRender')
        check(start >= 0, 'missing billboard passes')
        p._openFrame(0)
        let count
        try {
            count = p._runFramePasses(start, p.graph.passes.length, 0)
        } catch (error) {
            b.abortFrame?.()
            throw error
        }
        p._closeFrame(undefined, count)
        const primary = () => p.surfaces.get('o0').read
        const read = async id => {
            const result = await b.readPixels(id)
            return Array.from(result.data)
        }
        const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
        const center = (data, width, height) => {
            const start = 4 * ((height / 2) * width + width / 2)
            return data.slice(start, start + 4)
        }
        // Depth keys store the original particle slot in the green channel.
        const slots = async id => {
            const { data } = await nm.readRawRgbaTexture(b, id)
            return [data[1], data[5]]
        }
        const lastSlot = xyz.length / 4 - 1
        const billboard = points.consumers.find(consumer => consumer.op === 'render.pointsBillboardRender')
        const primaryOrder = p.graph.stepStateKeys[billboard.step].state.depthOrderA
        const first = await read(primary())
        check(same(await slots(primaryOrder), [lastSlot, 0]), 'front sort did not place red last')
        check(same(center(first, 64, 64), [255, 0, 0, 255]), 'front camera did not see red')
        const before = () => JSON.stringify([p.clock.stepsSinceStart, p.clock.lastStep, points.revision,
            renderer.camera.toJSON(), midi.getChannel(1), [...midi.getChannel(1).heldNotes], midi.noteGrid, audio])
        const initial = before()
        const snapshot = async () => {
            const bytes = []
            for (const id of [state.global_xyz, state.global_vel, state.global_rgba].map(texture).concat(points.getOwnedTextureIds())) {
                const { data } = await nm.readRawRgbaTexture(b, id)
                bytes.push(...new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
            }
            return bytes
        }
        const initialState = await snapshot()
        const checkPrimary = async () => {
            check(before() === initial, 'clock, revision, camera or external input changed')
            check(same(initialState, await snapshot()), 'point state changed')
            check(same(first, await read(primary())), 'primary pixels changed')
            check(same(await slots(primaryOrder), [lastSlot, 0]), 'primary sort changed')
        }
        const camera = { ...renderer.camera.toJSON(), pos: [0, 0, -2] }
        const originalEdit = p.clock.markEdit
        const originalGrid = midi.updateNoteGrid
        p.clock.markEdit = () => { throw new Error('view called markEdit') }
        midi.updateNoteGrid = () => { throw new Error('view consumed MIDI') }
        const view = renderer.createPointView(points)
        const baseline = nm.measurePipelineBytes(p)
        const baselineBudget = budget.liveBytes
        const targets = new Map(b.textures)
        const verifyMemory = () => {
            const measured = nm.measurePipelineBytes(p)
            check(measured.totalBytes - baseline.totalBytes === budget.liveBytes - baselineBudget, 'view byte accounting')
            check(measured.byCategory.object === baseline.byCategory.object, 'duplicated point state')
            const orderBytes = 2 * points.width * points.height * 4 * Float32Array.BYTES_PER_ELEMENT
            check(measured.byCategory.order === baseline.byCategory.order + orderBytes, 'order byte accounting')
            for (const entry of budget.entries()) {
                const record = b.textures.get(entry.id)
                check(record?.handle === entry.handle, 'wrong budget handle ' + entry.id)
            }
        }
        const draw = async (width, height) => {
            const result = view.render(camera, { width, height })
            check(result.revision === points.revision, 'stale revision')
            const image = b.textures.get(result.color)
            check(image.width === width && image.height === height, 'wrong viewport')
            const pixels = await read(result.color)
            check(same(center(pixels, width, height), [0, 0, 255, 255]), 'back camera did not see blue')
            check(!targets.has(result.order) && budget.get(result.order)?.category === 'order', 'order reused')
            check(same(await slots(result.order), [0, lastSlot]), 'back sort did not place blue last')
            verifyMemory()
            await checkPrimary()
            return pixels
        }
        const square = await draw(64, 64)
        const squareBytes = budget.liveBytes - baselineBudget
        const front = view.render(renderer.camera.toJSON())
        check(same(await slots(front.order), [lastSlot, 0]), 'camera change did not sort again')
        check(same(await read(front.color), first), 'same camera differs')
        check(same(await draw(64, 64), square), 'restored camera differs')
        const wide = await draw(96, 48)
        const previous = new Map([...b.textures].map(([id, rec]) => [id, rec.handle]))
        const current = budget.liveBytes
        const required = baseline.totalBytes + current - baselineBudget + squareBytes
        budget.setLimitBytes(required - 1)
        let refusal
        try {
            view.render(camera, { width: 64, height: 64 })
        } catch (error) {
            refusal = error
        }
        check(refusal instanceof nm.GpuMemoryBudgetError && refusal.requiredBytes === required, 'wrong refusal')
        check(current === budget.liveBytes && previous.size === b.textures.size, 'allocation on refusal')
        for (const [id, handle] of previous) check(b.textures.get(id)?.handle === handle, 'lost ' + id)
        check(same(await draw(96, 48), wide), 'refusal damaged prior view')
        budget.setLimitBytes(required)
        check(same(await draw(64, 64), square), 'exact budget')
        budget.setLimitBytes(required + 1)
        check(same(await draw(96, 48), wide), 'above budget')
        view.dispose()
        check(budget.liveBytes === baselineBudget && b.textures.size === targets.size, 'view removal leaked')
        for (const [id, rec] of targets) check(b.textures.get(id)?.handle === rec.handle, 'lost primary handle')
        await checkPrimary()
        midi.updateNoteGrid = originalGrid
        p.clock.markEdit = originalEdit
        await renderer.render(0)
        await checkPrimary()

        const survivor = renderer.createPointView(points)
        survivor.render(camera, { width: 64, height: 64 })
        const steps = p.clock.stepsSinceStart
        renderer.camera.set(camera)
        p.clock.markEdit()
        await renderer.render(0)
        check(p.clock.stepsSinceStart === steps + 1, 'single-view edit did not step')
        await b.device?.queue.onSubmittedWorkDone()
        if (b.device) {
            const error = await b.device.popErrorScope()
            check(!error, error?.message)
        }
        if (b.gl) check(b.gl.getError() === b.gl.NO_ERROR, 'WebGL error')
        await renderer.dispose()
        check(points.disposed && budget.liveCount === 0 && b.textures.size === 0, 'surviving GPU handles')
        return [first, square, wide]
    } finally {
        if (renderer.pipeline) await renderer.dispose()
    }
}

test('two-slot-depth shares a committed point revision across camera views', async () => {
    const url = await acquireServer(0, root, effectsDir)
    let browser
    try {
        browser = await launchShaderTestBrowser()
        let reference
        for (const backend of ['webgl2', 'webgpu']) {
            const page = await browser.newPage()
            const errors = []
            page.on('pageerror', error => errors.push(error.message))
            page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
            await page.goto(url + '/shaders/tests/blank.html')
            await page.setContent('<canvas width="64" height="64"></canvas>')
            const frames = await page.evaluate(twoSlotDepth, { backend, program: dsl })
            await page.close()
            assert.deepEqual(errors, [])
            if (reference) assert.deepEqual(frames, reference)
            else reference = frames
        }
    } finally {
        await browser?.close()
        releaseServer()
    }
})
