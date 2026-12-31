import assert from 'node:assert/strict'
import { referenceHash as hash } from './scene-signal-reference.mjs'

const isRecord = value => Boolean(value && typeof value === 'object' && !Array.isArray(value))
const ownProp = (obj, key) => (isRecord(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined)

function formatLabel(value) {
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

function assertDenseArray(value, label) {
    if (!Array.isArray(value)) {
        throw new TypeError(`${label} must be a dense array`)
    }
    for (let i = 0; i < value.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i)) {
            throw new RangeError(`${label} must not be sparse`)
        }
    }
    return value
}

function assertFiniteNumbers(value, label) {
    assertDenseArray(value, label)
    for (let i = 0; i < value.length; i++) {
        if (typeof value[i] !== 'number' || !Number.isFinite(value[i])) {
            throw new RangeError(`${label}[${i}] must be a finite number`)
        }
    }
    return value
}

// The Python reference builds sets of touched and expanded cells before
// moving any surviving walker. Check those sets directly against GPU state,
// independently of the raster election and separable neighborhood passes.
function simulate(births, { depth, iterations, size, steps }) {
    const depthCount = depth ? (size >= 256 ? 64 : 16) : 1
    const side = size / (depth ? (size >= 256 ? 8 : 4) : 2)
    const dims = [side, side, depthCount]
    const pool = births.xyz.length / 4
    const seeds = Math.max(1, Math.floor(Math.sqrt(Math.floor(side * 2))))
    const population = depth ? side * side + 2 * side * depthCount : side * side / 4
    const walkers = Math.min(pool - seeds, seeds * Math.floor(population / seeds))
    const key = ([x, y, z]) => x + side * (y + side * z)
    const wrap = (v, n) => ((v % n) + n) % n
    const occupied = new Map()
    const contacts = new Set()
    const expanded = new Set()
    function addNode(point, id, root) {
        occupied.set(key(point), id)
        for (let dz = depth ? -8 : 0; dz <= (depth ? 8 : 0); dz++) {
            for (let dy = -8; dy <= 8; dy++) {
                for (let dx = -8; dx <= 8; dx++) {
                    const x = point[0] + dx, y = point[1] + dy
                    if (root && !depth && (x < 0 || x >= side || y < 0 || y >= side)) continue
                    const address = key([wrap(x, side), wrap(y, side), wrap(point[2] + dz, depthCount)])
                    if (Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) <= 1) contacts.add(address)
                    expanded.add(address)
                }
            }
        }
    }

    const roots = new Set()
    const slots = []
    for (let rank = 0; rank < pool; rank++) {
        // For this 64×64 pool, the volume emitter uses a 16³ source.
        const root = (pool + (depth ? 16 * 16 + 16 : 64)) / 2
        const i = (Math.imul(rank, 4276115653) & (pool - 1)) ^ root
        if (rank >= seeds + walkers) continue
        const p = [births.xyz[4 * i], births.xyz[4 * i + 1], depth ? Math.fround(Math.fround(births.xyz[4 * i + 2] / depth) + 0.5) : 0]
            .map((v, k) => Math.max(0, Math.min(dims[k] - 1, Math.floor(v * dims[k]))))
        if (rank < seeds) {
            addNode(p, i, true)
            if (p[0] === 0 || p[1] === 0 || p[0] === side - 1 || p[1] === side - 1) roots.add(key(p))
        }
        slots.push({ id: i, p, seed: Math.floor(Math.fround(Math.fround(births.vel[4 * i + 3] + 0.5) * 65535)), walking: rank >= seeds })
    }
    // Adapt only the random stream to the emitter's stable slot seed.
    function random(v) {
        const a = Math.imul(v ^ (v >>> 16), 0x7feb352d)
        const b = Math.imul(a ^ (a >>> 15), 0x846ca68b)
        return (b ^ (b >>> 16)) >>> 0
    }
    let duplicates = 0, edgeRehits = 0
    for (let iteration = 1; iteration <= iterations * steps; iteration++) {
        const additions = new Map()
        for (const slot of slots) {
            if (!slot.walking || !contacts.has(key(slot.p))) continue
            slot.walking = false
            if (occupied.has(key(slot.p)) || additions.has(key(slot.p))) duplicates++
            if (roots.has(key(slot.p))) edgeRehits++
            additions.set(key(slot.p), slot)
        }
        for (const slot of additions.values()) addNode(slot.p, occupied.get(key(slot.p)) ?? slot.id, false)
        for (const slot of slots) {
            if (!slot.walking) continue
            const radius = expanded.has(key(slot.p)) ? 1 : 8
            const seed = hash(slot.id ^ hash(slot.seed ^ hash(1))) ^ Math.imul(iteration, 0x85ebca6b)
            slot.p = slot.p.map((v, k) => wrap(v + random(seed + k) % (2 * radius + 1) - radius, dims[k]))
        }
    }
    return { occupied, slots, dims, key, duplicates, seeds, edgeRehits }
}

export async function checkDla(page, baseUrl, backend) {
    if (!isRecord(page) || typeof page.evaluate !== 'function') {
        throw new TypeError('checkDla requires a Playwright page with evaluate()')
    }
    if (typeof baseUrl !== 'string' || !baseUrl.trim() || baseUrl.includes('\0')) {
        throw new TypeError('checkDla requires a non-empty baseUrl string without NUL bytes')
    }
    if (backend !== 'webgl2' && backend !== 'webgpu') {
        throw new TypeError(`checkDla backend must be webgl2 or webgpu (got ${formatLabel(backend)})`)
    }
    for (const [depth, size] of [[0, 128], [0.75, 128], [0.75, 256]]) {
        let reference
        for (const iterations of [1, 4]) {
            const config = { depth, iterations, size, steps: 8 / iterations }
            const result = await page.evaluate(async ({ baseUrl, backend, config }) => {
                const { CanvasRenderer } = await import(baseUrl + '/shaders/src/renderer/canvas.js')
                const { readRawRgbaTexture } = await import(baseUrl + '/shaders/src/runtime/point-resource.js')
                const { size, depth, iterations, steps } = config
                const canvas = document.createElement('canvas')
                canvas.width = canvas.height = size
                const r = new CanvasRenderer({ canvas, width: size, height: size,
                    basePath: baseUrl, useBundles: true, bundlePath: baseUrl + '/effects', preferWebGPU: backend === 'webgpu' })
                try {
                    await r.loadManifest()
                    await r.loadEffects(['synth/noise', 'render/pointsEmit', 'points/dla', 'render/pointsRender', 'render/pointsBillboardRender'])
                    async function capture(withSolver) {
                        const solver = withSolver ? `.dla(iterations: ${iterations}, anchorDensity: 2, density: ${depth ? 1 : 0.25})` : ''
                        const render = depth ? 'pointsBillboardRender(viewMode: perspective, blendMode: alpha)' : 'pointsRender()'
                        const scene = `search synth, points, render
noise(seed: 3).pointsEmit(stateSize: x64, depth: ${depth}, seed: 1, attrition: 0)${solver}.${render}.write(o0)
render(o0)`
                        try { await r.compile(scene) } catch (error) { throw Error(error.message || JSON.stringify(error)) }
                        r.stop()
                        r.pipeline.resetSimulation()
                        const p = r.pipeline
                        if (p.backend.getName().toLowerCase() !== backend) throw Error(p.backend.getName())
                        const owner = p.graph.passes.find(q => q.effectFunc === 'pointsEmit' && q.outputs.outXYZ)
                        const agent = p.graph.passes.find(q => q.effectFunc === 'dla' && q.outputs.outXYZ)
                        const read = async path => {
                            const id = p.surfaces.get(path.slice(7)).read
                            return Array.from((await readRawRgbaTexture(p.backend, id)).data)
                        }
                        await r.render(0)
                        const pulse = withSolver && !depth && iterations === 4
                        const initial = pulse && await read(agent.inputs.walkTex)
                        if (withSolver) {
                            for (let i = 1; i < steps; i++) await r.render(i / 600)
                        }
                        const output = { xyz: await read(owner.outputs.outXYZ), vel: await read(owner.outputs.outVel),
                            status: agent ? (await read(agent.inputs.walkTex)).filter((_, i) => i % 4 === 3) : null }
                        if (pulse) {
                            const emitter = 'step_' + owner.stepIndex
                            // The demo and Noisedeck buttons pulse the raw uniforms
                            // directly, outside applyStepParameterValues.
                            const press = value => {
                                p.globalUniforms.resetState = value
                                for (const pass of p.graph.passes) {
                                    if (pass.uniforms) pass.uniforms.resetState = value
                                }
                            }
                            let tick = steps
                            for (let repeat = 0; repeat < 2; repeat++) {
                                press(true)
                                await r.render(tick++ / 600)
                                const restart = await read(agent.inputs.walkTex)
                                if (restart.some((v, i) => v !== initial[i])) throw Error('Button reset retained old walks')
                                press(false)
                                await r.render(tick++ / 600)
                                const grown = await read(owner.outputs.outXYZ)
                                if (grown.some((v, i) => v !== output.xyz[i])) throw Error('Regrowth diverged after reset')
                            }
                            r.applyStepParameterValues({ [emitter]: { resetState: true } })
                            await r.render(tick / 600)
                            const restart = await read(agent.inputs.walkTex)
                            if (restart.some((v, i) => v !== initial[i])) throw Error('DLA reset retained old walks')
                            r.applyStepParameterValues({ [emitter]: { resetState: false },
                                ['step_' + agent.stepIndex]: { decay: 0.5 } })
                            // Age the just-born contacts through expiry in a grouped tick.
                            for (let i = 1; i <= 16; i++) await r.render((tick + i) / 600)
                            const aged = await read(agent.inputs.walkTex)
                            const positions = await read(owner.outputs.outXYZ)
                            let expired = 0
                            for (let i = 3; i < aged.length; i += 4) {
                                if (initial[i] >= 0 || initial[i] < -4) continue
                                if (aged[i] !== 8388608 || positions[i] !== 0) throw Error('DLA expiry leaked a particle')
                                expired++
                            }
                            if (!expired) throw Error('Missing contacts at the decay boundary')
                        }
                        return output
                    }
                    return { births: await capture(false), final: await capture(true) }
                } finally {
                    await r.dispose()
                }
            }, { baseUrl, backend, config })
            const births = ownProp(result, 'births')
            const finalState = ownProp(result, 'final')
            if (!isRecord(births) || !isRecord(finalState)) {
                throw new TypeError('checkDla expected evaluation result with own births and final')
            }
            const birthXyz = assertFiniteNumbers(ownProp(births, 'xyz'), 'checkDla births.xyz')
            const birthVel = assertFiniteNumbers(ownProp(births, 'vel'), 'checkDla births.vel')
            const xyz = assertFiniteNumbers(ownProp(finalState, 'xyz'), 'checkDla final.xyz')
            const vel = assertFiniteNumbers(ownProp(finalState, 'vel'), 'checkDla final.vel')
            const status = assertFiniteNumbers(ownProp(finalState, 'status'), 'checkDla final.status')
            if (birthXyz.length === 0 || birthXyz.length % 4 !== 0) {
                throw new RangeError('checkDla births.xyz length must be a positive multiple of 4')
            }
            const pool = birthXyz.length / 4
            const minRoot = (pool + (depth ? 16 * 16 + 16 : 64)) / 2
            if ((pool & (pool - 1)) !== 0 || minRoot >= pool) {
                throw new RangeError(`checkDla particle pool (${pool}) must be a power of two larger than the emitter root offset`)
            }
            if (birthVel.length !== birthXyz.length) {
                throw new RangeError('checkDla births.vel length must match births.xyz length')
            }
            if (xyz.length !== birthXyz.length) {
                throw new RangeError('checkDla final.xyz length must match births.xyz length')
            }
            if (vel.length !== birthXyz.length) {
                throw new RangeError('checkDla final.vel length must match births.xyz length')
            }
            if (status.length !== pool) {
                throw new RangeError('checkDla final.status length must match particle pool size')
            }
            const { slots, occupied, dims, key, duplicates, seeds, edgeRehits } = simulate({ xyz: birthXyz, vel: birthVel }, config)
            const label = `${backend} depth=${depth} size=${size} iterations=${iterations}`
            assert.ok(occupied.size > seeds && duplicates > 0, label + ': exercise growth and collisions')
            if (!depth) assert.ok(edgeRehits > 0, label + ': activate a clipped seed at the edge')
            assert.equal(status.filter(w => w < 0).length, occupied.size, label + ': unique occupied cells')
            for (const { id, p, walking } of slots) {
                const attached = occupied.get(key(p)) === id
                assert.equal(xyz[4 * id + 3], attached || walking ? 1 : 0, label + ' slot ' + id)
                if (!attached && !walking) continue
                assert.equal(Math.sign(status[id]), attached ? -1 : 1, label + ' status ' + id)
                for (let k = 0; k < 3; k++) {
                    const expected = (p[k] + 0.5) / dims[k]
                    const actual = xyz[4 * id + k]
                    const center = k === 2 ? (expected - 0.5) * depth : expected
                    const tolerance = attached && depth ? 0.371 * (k === 2 ? depth : 1) / dims[k] : 0
                    assert.ok(Math.abs(actual - center) <= tolerance, label + ' coordinate ' + id + '/' + k)
                    if (attached) assert.equal(vel[4 * id + k], 0, label + ': contacts must stay still')
                }
            }
            if (reference) {
                assert.deepEqual(status, reference.status, label + ': iteration grouping changed the aggregate')
                // A connecting sample may be on its birth tick in only one
                // grouping. Coordinates and occupancy must still agree.
                const positions = data => data.map((v, i) => i % 4 === 3 ? Math.min(v, 1) : v)
                assert.deepEqual(positions(xyz), positions(reference.xyz), label + ': iteration grouping changed the positions')
            }
            reference = finalState
            console.log('DLA', label, 'occupied', occupied.size, 'duplicates', duplicates)
        }
    }
}
