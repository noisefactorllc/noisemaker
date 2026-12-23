import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { isReadbackPerformanceWarning } from '../../scripts/lib/shader-parity-attestation.mjs'
import { launchShaderTestBrowser } from '../../scripts/lib/shader-test-browser.mjs'
import { activeCount, byteLimit, liveLimit, lastVerified, permutation, pixelError, raster, resized, workloads } from './helpers/gaussian-capacity.mjs'

const root = fileURLToPath(new URL('../../', import.meta.url))
process.env.SHADE_PROJECT_ROOT = root
const effectsDir = process.env.SHADE_EFFECTS_DIR
if (!effectsDir) throw new Error('SHADE_EFFECTS_DIR is required when running against the engine-only checkout')
const { acquireServer, releaseServer } = await import('../../vendor/shade-mcp/harness/index.js')
const cases = workloads()
const results = new Map()
let url, browser
before(async () => {
    url = await acquireServer(0, root, effectsDir)
    browser = await launchShaderTestBrowser()
    console.log(JSON.stringify({ platform: os.platform(), release: os.release(), cpu: os.cpus()[0].model,
        chromium: browser.version(), byteLimit, liveLimit, raster, resized }))
})

test('capacity controls reject a corrupt permutation, pixels and noncontiguous support', () => {
    const expected = { slots: [3, 2, 0, 1], distance: [0, 0, 2, 4] }
    const ids = [0, 1, 0, 0, 0, 1, 0, 1, 0, 1, 0, 2, 0, 1, 0, 3]
    const order = [1, 1, 4, 4, 0, 1, 2, 4, 0, 0, 0, 4, 1, 0, 0, 4]
    const validate = () => permutation({ count: 4, objects: 1 }, expected, order, ids)
    validate()
    order[12] = 0
    assert.throws(validate, /permutation mismatch/)
    order[12] = 1
    ids[15] = 1
    assert.throws(validate, /permutation mismatch/)
    assert.throws(() => pixelError([0, 1], [0, 0]), /pixel error/)
    assert.throws(() => pixelError([NaN], [0]), /pixel error/)
    assert.equal(lastVerified([{ value: 1 }, { value: 2, refused: true }, { value: 3 }], row => !row.refused), 1)
})

async function run(spec, backend) {
    // Isolate the largest admitted storage tier from the other device and cases.
    const owner = spec.count === 262144 && activeCount(spec) <= liveLimit ? await launchShaderTestBrowser() : browser
    const page = await owner.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', message => {
        if (isReadbackPerformanceWarning(message.type(), message.text())) return
        if (['warning', 'error'].includes(message.type())) errors.push(message.text())
    })
    try {
        await page.goto(url + '/shaders/tests/blank.html')
        const result = await page.evaluate(async ({ spec, backend }) => {
            const { measure } = await import('/shaders/tests/helpers/gaussian-benchmark.mjs')
            return measure(spec, backend)
        }, { spec, backend })
        return result
    } finally {
        await page.close()
        if (owner !== browser) await owner.close()
        assert.deepEqual(errors, [], backend + ' console or page error: ' + errors.join(' | '))
    }
}

for (const spec of cases) {
    const label = [spec.source, spec.occupancy, spec.axis, spec.value].join('/')
    const admissionOnly = spec.count === 1048576 || activeCount(spec) > liveLimit
    test(admissionOnly ? 'refusal before allocation ' + label : label, { timeout: 120000 }, async () => {
        const pair = {}, failures = []
        for (const backend of ['webgl2', 'webgpu']) {
            let result
            try {
                result = await run(spec, backend)
            } catch (error) {
                console.error('REJECT', backend, label, error.message)
                failures.push(error)
                continue
            }
            const { images, ...record } = result
            console.log('MEASURE', JSON.stringify({ backend, label, ...record }))
            assert.equal(record.requestedLive, activeCount(spec))
            if (spec.count === 1048576 || activeCount(spec) > liveLimit) {
                assert.equal(record.refused, spec.count === 1048576 ? 'byte limit' : 'outside repeat live range')
                if (spec.count === 1048576) assert.equal(record.minBytes, 171971088)
                assert.equal(record.ms, undefined)
                assert.equal(images.length, 0)
            } else {
                assert.equal(record.refused, undefined)
                assert.equal(record.live, activeCount(spec))
                assert.ok(record.bytes.peak <= byteLimit)
                assert.equal(images.length, spec.cameras * 2)
            }
            pair[backend] = { ...record, images }
        }
        if (failures.length) throw new AggregateError(failures, label)
        assert.equal(Boolean(pair.webgl2.refused), Boolean(pair.webgpu.refused))
        assert.equal(pair.webgl2.live, pair.webgpu.live)
        for (const [i, image] of pair.webgl2.images.entries()) pixelError(image, pair.webgpu.images[i])
        results.set(spec, pair)
    })
}

after(async () => {
    if (browser) await browser.close()
    await releaseServer()
    if (results.size !== cases.length) return
    for (const backend of ['webgl2', 'webgpu']) {
        for (const source of ['ply', 'animated']) {
            const all = cases.filter(s => s.source === source)
            const groups = ['full', 'dead17', 'live16'].map(occupancy =>
                all.filter(s => s.axis === 'occupancy' && s.occupancy === occupancy))
            for (const axis of ['area', 'overlap', 'cameras', 'split']) {
                const first = all[0]
                const value = { area: first.sigma, overlap: first.grid ** 2, cameras: 1, split: 1 }[axis]
                groups.push([{ ...first, value, baseline: first }, ...all.filter(s => s.axis === axis)])
            }
            for (const group of groups) {
                const data = row => results.get(row.baseline ?? row)[backend]
                const hardware = data(group[0]).hardware
                assert.ok(group.every(row => data(row).hardware === hardware), 'device changed within range')
                const end = lastVerified(group, row => !data(row).refused)
                const realtime = lastVerified(group, row => !data(row).refused && data(row).ms.frame <= 16.67)
                console.log('RANGE', JSON.stringify({ backend, hardware, source, axis: group[1].axis,
                    occupancy: group[1].occupancy, end, realtime }))
            }
        }
    }
})
