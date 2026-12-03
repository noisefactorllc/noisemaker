#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const parityLibrary = new URL('../../scripts/lib/shader-parity-attestation.mjs', import.meta.url).href

function fixture(t, mode = 'pass') {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'portable-catalog-attestation-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const write = (name, value) => {
        const file = path.join(root, name)
        fs.mkdirSync(path.dirname(file), { recursive: true })
        fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
    }
    const ids = ['filter/example', 'synth/example']
    write('shaders/tests/fixtures/portable/catalog-baseline.json', { effectIds: ids })
    for (const id of ids) {
        const base = `shaders/effects/${id}`
        write(`${base}/definition.json`, { name: id })
        write(`${base}/definition.js`, 'export default {}\n')
        write(`${base}/glsl/main.glsl`, 'void main() {}\n')
        write(`${base}/wgsl/main.wgsl`, '@fragment fn main() {}\n')
        write(`${base}/parity-case.json`, {
            schemaVersion: 1, effects: [id], dsl: 'example().write(o0)\nrender(o0)',
            surface: 'o0', resolution: [2, 2], epsilon: 0, requireColorVariation: true,
        })
        if (mode.startsWith('near')) {
            const parityCase = JSON.parse(fs.readFileSync(path.join(root, base, 'parity-case.json')))
            if (mode === 'near-wrong-case') parityCase.dsl = 'example(seed: 2).write(o0)\nrender(o0)'
            write(`${base}/parity-near.json`, {
                schemaVersion: 1, effect: id, decision: 'Test approval', cause: 'Test fixture', review: 'Test review',
                cases: [{ case: parityCase, channels: [{ x: 0, y: 0, channel: 0, maxDiff: 1, webgl2: 11, webgpu: 10 }] }],
            })
        }
    }
    // The GPU recorder is the process boundary of this CPU contract test.
    // It writes real files and can fail, skip, or change another case's source.
    write('scripts/attest-shader-parity.mjs', `
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { computeFileHash, computeParitySourceHash, PARITY_ATTESTATION_SCHEMA_VERSION } from ${JSON.stringify(parityLibrary)}
const root = process.cwd()
const id = process.argv[2]
if (process.argv[3] !== '--write' || process.argv.length !== 4) process.exit(9)
fs.appendFileSync(path.join(root, 'calls.jsonl'), JSON.stringify(id) + '\\n')
const mode = ${JSON.stringify(mode)}
if (mode === 'fail') process.exit(7)
if (mode === 'skip') { console.log('SKIP ' + id); process.exit(0) }
const dir = path.join(root, 'shaders/effects', id)
const casePath = path.join(dir, 'parity-case.json')
const c = JSON.parse(fs.readFileSync(casePath, 'utf8'))
const frame = { width: 2, height: 2, nonzeroRgbPixels: 4, nonzeroAlphaPixels: 4, uniqueColors: 4 }
const evidence = {
    schemaVersion: PARITY_ATTESTATION_SCHEMA_VERSION, effect: id,
    sourceHash: computeParitySourceHash(root, c), caseHash: computeFileHash(casePath),
    resolution: c.resolution, frames: { webgl2: frame, webgpu: frame },
    execution: { webgl2TargetPasses: 1, webgpuTargetPasses: 1 },
    parity: { epsilon: 0, maxDiff: 0, meanDiff: 0, mismatchCount: 0, mismatchPercent: 0 }
}
if (mode === 'mismatch') evidence.parity.mismatchCount = 1
if (mode === 'empty') evidence.frames.webgpu = { ...frame, nonzeroRgbPixels: 0 }
if (mode === 'stale') evidence.sourceHash = 'stale'
if (mode.startsWith('near')) {
    const differences = [{ x: 0, y: 0, channel: 0, webgl2: 11, webgpu: 10, difference: 1 }]
    if (mode === 'near-extra') differences.push({ x: 1, y: 0, channel: 0, webgl2: 11, webgpu: 10, difference: 1 })
    evidence.parity = { epsilon: 0, maxDiff: 1, meanDiff: differences.length / 16,
        mismatchCount: differences.length, mismatchPercent: differences.length / 16 * 100 }
    evidence.near = { status: 'near', differences,
        policyHash: crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, 'parity-near.json'))).digest('hex') }
}
const output = path.join(dir, 'parity-attestation.json')
fs.writeFileSync(output, JSON.stringify(evidence))
if (mode === 'drift' && id === 'synth/example') fs.appendFileSync(path.join(root, 'shaders/effects/filter/example/glsl/main.glsl'), '// changed\\n')
if (mode === 'case-drift' && id === 'synth/example') fs.appendFileSync(path.join(root, 'shaders/effects/filter/example/parity-case.json'), '\\n')
if (mode === 'catalog-drift') fs.writeFileSync(path.join(root, 'shaders/tests/fixtures/portable/catalog-baseline.json'), JSON.stringify({ effectIds: [id] }))
console.log('Wrote ' + (mode === 'windows-log' ? path.win32.join(...path.relative(root, output).split(path.sep)) : path.relative(root, output)))
`)
    return { root, ids, write }
}

async function collect(root) {
    const { attestPortableCatalog } = await import('../../scripts/attest-portable-catalog.mjs')
    return attestPortableCatalog(root)
}

test('catalog recorder runs every exact namespaced baseline ID and verifies both backend results', async t => {
    const { root, ids } = fixture(t)
    const report = await collect(root)
    assert.deepEqual(report.completedEffectIds, ids)
    assert.deepEqual(report.backendResults.webgl2.effectIds, ids)
    assert.deepEqual(report.backendResults.webgpu.effectIds, ids)
    assert.deepEqual(report.skipped, [])
    assert.deepEqual(report.failed, [])
    assert.deepEqual(fs.readFileSync(path.join(root, 'calls.jsonl'), 'utf8').trim().split('\n').map(JSON.parse), ids)
})

test('catalog recorder accepts native Windows paths reported by the GPU recorder', async t => {
    const { root, ids } = fixture(t, 'windows-log')
    const report = await collect(root)
    assert.deepEqual(report.completedEffectIds, ids)
    assert.deepEqual(report.skipped, [])
    assert.deepEqual(report.failed, [])
})

test('catalog recorder keeps reviewed near metrics and names near cases separately', async t => {
    const { root, ids } = fixture(t, 'near')
    const report = await collect(root)
    assert.deepEqual(report.completedEffectIds, ids)
    assert.deepEqual(report.nearEffectIds, ids)
    for (const id of ids) {
        const evidence = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects', id, 'parity-attestation.json')))
        assert.equal(evidence.parity.mismatchCount, 1)
        assert.equal(evidence.near.status, 'near')
    }
})

for (const mode of ['near-extra', 'near-wrong-case']) test(`catalog recorder refuses ${mode}`, async t => {
    const { root } = fixture(t, mode)
    await assert.rejects(collect(root))
})

for (const [name, mutate, error] of [
    ['missing native definition', f => fs.unlinkSync(path.join(f.root, 'shaders/effects/filter/example/definition.json')), /native catalog/],
    ['missing case', f => fs.unlinkSync(path.join(f.root, 'shaders/effects/filter/example/parity-case.json')), /case ID set/],
    ['extra case replacing an ID at the same count', f => {
        fs.renameSync(path.join(f.root, 'shaders/effects/filter/example'), path.join(f.root, 'shaders/effects/filter/other'))
    }, /ID set/],
    ['duplicate baseline ID', f => f.write('shaders/tests/fixtures/portable/catalog-baseline.json', { effectIds: [f.ids[0], f.ids[0]] }), /duplicate/],
    ['empty baseline', f => f.write('shaders/tests/fixtures/portable/catalog-baseline.json', { effectIds: [] }), /non-empty/],
    ['invalid epsilon', f => {
        const p = path.join(f.root, 'shaders/effects/filter/example/parity-case.json')
        const c = JSON.parse(fs.readFileSync(p, 'utf8')); c.epsilon = 1; f.write(path.relative(f.root, p), c)
    }, /epsilon/],
]) {
    test(`catalog recorder refuses ${name} before invoking the GPU recorder`, async t => {
        const f = fixture(t)
        mutate(f)
        await assert.rejects(collect(f.root), error)
        assert.equal(fs.existsSync(path.join(f.root, 'calls.jsonl')), false)
    })
}

for (const [mode, error] of [
    ['fail', /recorder failed/], ['skip', /did not write/], ['mismatch', /mismatch count/],
    ['empty', /empty/], ['stale', /source hash is stale/],
    ['drift', /changed during collection/], ['case-drift', /changed during collection/],
    ['catalog-drift', /changed during collection/],
]) {
    test(`catalog recorder refuses ${mode} from a child that ${mode === 'fail' ? 'fails' : 'exits zero'}`, async t => {
        const { root } = fixture(t, mode)
        await assert.rejects(collect(root), error)
    })
}

test('a zero-exit skip cannot reuse an already valid attestation', async t => {
    const good = fixture(t)
    await collect(good.root)
    const skipping = fixture(t, 'skip')
    fs.copyFileSync(path.join(skipping.root, 'scripts/attest-shader-parity.mjs'), path.join(good.root, 'scripts/attest-shader-parity.mjs'))
    await assert.rejects(collect(good.root), /did not write/)
})
