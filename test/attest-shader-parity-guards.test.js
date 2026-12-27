import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..')
const ATTEST_SCRIPT = path.join(REPO_ROOT, 'scripts/attest-shader-parity.mjs')

function withProtoProps(props, fn) {
    const keys = Object.keys(props)
    try {
        for (const key of keys) {
            Object.defineProperty(Object.prototype, key, {
                value: props[key],
                configurable: true,
                writable: true,
                enumerable: false,
            })
        }
        return fn()
    } finally {
        for (const key of keys) {
            delete Object.prototype[key]
        }
    }
}

test('attest-shader-parity guards direct entry and validates CLI arguments strictly', async () => {
    const importCheck = spawnSync(
        process.execPath,
        [
            '--input-type=module',
            '-e',
            `const m = await import(${JSON.stringify(pathToFileURL(ATTEST_SCRIPT).href)}); console.log('IMPORTED:' + typeof m.parseAttestArgs + ':' + typeof m.buildTilePlan + ':' + typeof m.buildTimelinePlan + ':' + typeof m.main)`,
        ],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000 },
    )
    assert.equal(importCheck.status, 0, importCheck.stderr)
    assert.match(
        importCheck.stdout,
        /IMPORTED:function:function:function:function/,
        `import must not exit early; stdout=${importCheck.stdout}`,
    )

    const mod = await import('../scripts/attest-shader-parity.mjs')
    assert.deepEqual(mod.parseAttestArgs(['synth/noise']), { help: false, effectId: 'synth/noise', write: false })
    assert.deepEqual(mod.parseAttestArgs(['synth/noise', '--write']), { help: false, effectId: 'synth/noise', write: true })
    assert.deepEqual(mod.parseAttestArgs(['--write', 'synth/noise']), { help: false, effectId: 'synth/noise', write: true })
    assert.deepEqual(mod.parseAttestArgs(['--help']), { help: true, effectId: null, write: false })
    assert.deepEqual(mod.parseAttestArgs(['-h']), { help: true, effectId: null, write: false })

    assert.throws(() => mod.parseAttestArgs(null), TypeError)
    assert.throws(() => mod.parseAttestArgs('synth/noise'), TypeError)
    const sparse = new Array(1)
    assert.throws(() => mod.parseAttestArgs(sparse), TypeError)
    assert.throws(() => mod.parseAttestArgs([123]), TypeError)
    assert.throws(() => mod.parseAttestArgs(['--help', 123]), TypeError)
    assert.throws(() => mod.parseAttestArgs(['synth/noise', 123]), TypeError)

    assert.throws(() => mod.parseAttestArgs([]), /effect/i)
    assert.throws(() => mod.parseAttestArgs(['--write']), /effect/i)
    assert.throws(() => mod.parseAttestArgs(['   ']), /effect/i)
    assert.throws(() => mod.parseAttestArgs(['synth/noise\0']), /NUL/)
    assert.throws(() => mod.parseAttestArgs(['--help', 'synth/noise\0']), /NUL/)
    assert.throws(() => mod.parseAttestArgs(['--bogus']), /Unknown/i)
    assert.throws(() => mod.parseAttestArgs(['-x']), /Unknown/i)
    assert.throws(() => mod.parseAttestArgs(['--write=true']), /Unknown/i)
    assert.throws(() => mod.parseAttestArgs(['synth/noise', '--bogus']), /Unknown/i)
    assert.throws(() => mod.parseAttestArgs(['synth/noise', '--write', '--write']), /Duplicate/i)
    assert.throws(() => mod.parseAttestArgs(['synth/noise', 'filter/blur']), /Unexpected/i)

    assert.equal(typeof mod.isDirectEntry, 'function')
    assert.equal(mod.isDirectEntry(123), false)
    assert.equal(mod.isDirectEntry(null), false)
    assert.equal(mod.isDirectEntry(''), false)
    assert.equal(mod.isDirectEntry(Buffer.from('scripts/attest-shader-parity.mjs')), false)
    assert.equal(mod.isDirectEntry(new URL('file:///tmp/attest-shader-parity.mjs')), false)
    assert.equal(mod.isDirectEntry('/tmp/attest-shader-parity\0.mjs'), false)
    assert.equal(mod.isDirectEntry(ATTEST_SCRIPT), true)

    const cliHelp = spawnSync(process.execPath, [ATTEST_SCRIPT, '--help'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliHelp.status, 0, cliHelp.stderr)
    assert.match(cliHelp.stdout, /Usage:/i)

    const cliShortHelp = spawnSync(process.execPath, [ATTEST_SCRIPT, '-h'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliShortHelp.status, 0, cliShortHelp.stderr)
    assert.match(cliShortHelp.stdout, /Usage:/i)

    for (const badArgs of [[], ['--bogus'], ['synth/noise', '--write', '--write'], ['synth/noise', 'filter/blur']]) {
        const res = spawnSync(process.execPath, [ATTEST_SCRIPT, ...badArgs], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 15000,
        })
        assert.equal(res.status, 2, `expected exit 2 for ${JSON.stringify(badArgs)}, got ${res.status}: ${res.stderr}`)
        assert.match(res.stderr, /Usage:/i)
    }
})

test('attest-shader-parity buildTilePlan and buildTimelinePlan require own properties and plain objects', async () => {
    const { buildTilePlan, buildTimelinePlan } = await import('../scripts/attest-shader-parity.mjs')

    assert.throws(() => buildTilePlan(null), TypeError)
    assert.throws(() => buildTilePlan([]), TypeError)
    assert.throws(() => buildTilePlan({ resolution: [8, 8], tiles: true }), TypeError)
    assert.throws(() => buildTilePlan({ resolution: [8, 8], tiles: { size: [0, 4] } }), TypeError)
    assert.throws(() => buildTilePlan({ resolution: [8, 8], tiles: { size: [3, 4] } }), RangeError)
    assert.throws(() => buildTilePlan({ resolution: [8, 8], tiles: { size: [4, 4], renderScale: 0 } }), RangeError)
    assert.throws(() => buildTimelinePlan(null), TypeError)
    assert.throws(() => buildTimelinePlan([]), TypeError)
    assert.throws(() => buildTimelinePlan({ timeline: true }), TypeError)
    const sparseFrames = new Array(2)
    sparseFrames[0] = 0
    assert.throws(() => buildTimelinePlan({ timeline: { frames: sparseFrames } }), TypeError)
    assert.throws(() => buildTimelinePlan({ timeline: { frames: [0, 1], loopSeconds: 0 } }), RangeError)

    withProtoProps(
        {
            tiles: { size: [4, 4], renderScale: 2 },
            renderScale: 9,
            timeline: { frames: [0, 1], loopSeconds: 5 },
            loopSeconds: 99,
        },
        () => {
            assert.equal(buildTilePlan({ resolution: [8, 8] }), null)
            assert.equal(buildTimelinePlan({ resolution: [8, 8] }), null)

            const tilePlan = buildTilePlan({ resolution: [8, 8], tiles: { size: [4, 4] } })
            assert.deepEqual(tilePlan, {
                fullResolution: [8, 8],
                renderScale: 1,
                tiles: [
                    { offset: [0, 0] },
                    { offset: [4, 0] },
                    { offset: [0, 4] },
                    { offset: [4, 4] },
                ],
            })

            const timelinePlan = buildTimelinePlan({ timeline: { frames: [0, 1] } })
            assert.equal(timelinePlan.loopSeconds, 10)
            assert.deepEqual(timelinePlan.frames, [0, 1])
            assert.deepEqual(timelinePlan.times, [0, 1 / 600])
        },
    )
})

test('near parity selects one reviewed GPU for the whole frame', async t => {
    const fs = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { readNearParityPolicy, recordNearParityEvidence, validateRecordedParityAttestation } =
        await import('../scripts/lib/shader-parity-near.mjs')
    const { comparePixelFrames } = await import('../scripts/lib/shader-parity-attestation.mjs')
    const root = fs.mkdtempSync(path.join(tmpdir(), 'near-'))
    t.after(() => fs.rmSync(root, { recursive: true }))
    const effectId = 'filter/rotate'
    const dir = path.join(root, 'shaders/effects', effectId)
    fs.mkdirSync(dir, { recursive: true })
    const resolution = [64, 64]
    const parityCase = {
        schemaVersion: 1, effects: ['synth/noise', effectId], surface: 'o0', resolution, epsilon: 0, requireColorVariation: true,
        dsl: 'search synth, filter\nnoise().rotate().write(o0)\nrender(o0)',
    }
    const renderer = model => `ANGLE (Apple, ANGLE Metal Renderer: Apple ${model}, Unspecified Version)`
    const m2 = renderer('M2'), m4 = renderer('M4')
    const a = [3, 4, 1, 80, 81], b = [3, 4, 1, 80, 79]
    const c = [5, 6, 2, 10, 12], d = [5, 6, 2, 12, 10]
    const channel = ([x, y, index, webgl2, webgpu]) => ({
        x, y, channel: index, webgl2, webgpu, maxDiff: Math.abs(webgl2 - webgpu),
    })
    function read(baselines, extra = []) {
        const record = {
            schemaVersion: 2, effect: effectId, decision: 'near', cause: 'rounding', review: 'checked',
            cases: [{ case: parityCase, baselines: [
                ...Object.entries(baselines).map(([gpu, channels]) => ({ gpu, channels })), ...extra,
            ] }],
        }
        fs.writeFileSync(path.join(dir, 'parity-near.json'), JSON.stringify(record))
        return readNearParityPolicy(root, effectId, parityCase)
    }
    const baselines = { [m2]: [a, c].map(channel), [m4]: [b, d].map(channel) }
    assert.throws(() => read(baselines, [{ gpu: m2, channels: [channel(d)] }]), /near policy GPU/)
    const policy = read(baselines)
    const stats = { width: 64, height: 64, nonzeroRgbPixels: 1, nonzeroAlphaPixels: 1, uniqueColors: 2 }
    const expected = { effectId, resolution, parityCase, sourceHash: 'source', caseHash: 'case', epsilon: 0 }
    function measure(gpu, rows) {
        const gl = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
        const wg = structuredClone(gl)
        for (const [x, y, index, left, right] of rows) {
            const offset = (y * 64 + x) * 4 + index
            gl.data[offset] = left
            wg.data[offset] = right
        }
        const parity = comparePixelFrames(gl, wg)
        const near = recordNearParityEvidence(gl, wg, parity, policy, gpu)
        return {
            schemaVersion: 2, effect: effectId, resolution, sourceHash: 'source', caseHash: 'case',
            frames: { webgl2: stats, webgpu: stats },
            execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 }, parity, near,
        }
    }
    for (const [gpu, rows] of [[m2, [a, c]], [m4, [b, d]]]) {
        const report = measure(gpu, rows)
        assert.equal(report.near.gpu, gpu)
        const verify = value => validateRecordedParityAttestation(value, expected, policy)
        assert.deepEqual(verify(report), [])
        for (const changed of [{ gpu: m2 === gpu ? m4 : m2 }, { gpu: renderer('M3') }, { gpu: undefined },
            { policyHash: 'stale' }, { differences: [...report.near.differences, report.near.differences[0]] }]) {
            assert.ok(verify({ ...report, near: { ...report.near, ...changed } }).length)
        }
        assert.ok(verify({ ...report, parity: { ...report.parity, epsilon: 1 } }).length)
    }
    for (const [gpu, rows] of [
        [m2, [b]], [m2, [d]], [m4, [a]], [m4, [c]], [m2, [a, d]], [m4, [b, c]],
        [m2, [[3, 4, 1, 81, 82]]], [m4, [[3, 4, 1, 79, 78]]], [m2, [[5, 6, 2, 11, 13]]],
        [m2, [[4, 3, 1, 80, 81]]], [m2, [[3, 4, 2, 80, 81]]], [renderer('M3'), [a]], [undefined, [b]],
    ]) assert.throws(() => measure(gpu, rows), /PIXEL PARITY FAILED/)
    for (const bad of [
        {}, { [m2]: [] }, { [m2]: [channel(a), channel(a)] }, { [renderer('M3')]: [channel(a)] },
        { [m2]: [{ ...channel(a), maxDiff: 2 }] }, { [m2]: [{ ...channel(a), channel: 3 }] },
    ]) assert.throws(() => read(bad), /near policy/)
})

test('near parity requires matching physical WebGL and WebGPU identities', async () => {
    const { nearParityGpu } = await import('../scripts/lib/shader-parity-near.mjs')
    const host = { model: 'Apple M2', vendor: 'sppci_vendor_Apple' }
    const renderer = 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)'
    const info = { vendor: 'apple', architecture: 'metal-3', device: '', description: '', isFallbackAdapter: false }
    assert.equal(nearParityGpu(renderer, info, [host]), renderer)
    const m4 = renderer.replace('M2', 'M4')
    assert.equal(nearParityGpu(m4, { ...info, device: '0x0000', description: 'Apple M4' },
        [{ ...host, model: 'Apple M4' }]), m4)
    for (const bad of [{ isFallbackAdapter: true }, { isFallbackAdapter: undefined }, { device: 'other' },
        { description: 'Apple M4' }, { vendor: 'other' }, { architecture: 'unknown' }]) {
        assert.throws(() => nearParityGpu(renderer, { ...info, ...bad }, [host]), /unsupported near policy GPU/)
    }
    for (const hosts of [[], [host, host], [{ ...host, model: 'Apple M4' }]]) {
        assert.throws(() => nearParityGpu(renderer, info, hosts), /unsupported near policy GPU/)
    }
    assert.throws(() => nearParityGpu('unknown', info, [host]), /unsupported near policy GPU/)
})
