import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

function fixture() {
    const ids = ['filter/example', 'synth/example']
    const meta = { version: '1.5.36', git_hash: '1'.repeat(40) }
    const files = new Map([
        ['deployment-meta.json', JSON.stringify(meta)],
        ['noisemaker-shaders-core.esm.js', 'export class CanvasRenderer {}'],
        ['effects/manifest.json', JSON.stringify(Object.fromEntries(ids.map(id => [id, {}])))],
        ...ids.map(id => [`effects/${id}.js`, 'export default {}']),
    ])
    const sums = [...files].map(([name, body]) => `${crypto.createHash('sha256').update(body).digest('hex')}  ${name}`).join('\n') + '\n'
    const responses = new Map([['/1/deployment-meta.json', JSON.stringify(meta)], ['/1.5.36/SHA256SUMS', sums],
        ...[...files].map(([name, body]) => [`/1.5.36/${name}`, body])])
    const requests = []
    const fetcher = async url => {
        const key = new URL(url).pathname
        requests.push(key)
        const body = responses.get(key)
        return new Response(body ?? 'missing', { status: body === undefined ? 404 : 200 })
    }
    return { ids, meta, version: meta.version, source: meta.git_hash, files, sums, responses, requests, fetcher }
}

test('delivery reference verifies the pinned immutable 1.x release without reading a rolling alias', async () => {
    const { fetchDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const f = fixture(), destination = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-'))
    try {
        const result = await fetchDeliveryReference(destination, { expectedIds: f.ids, version: f.version, source: f.source, fetcher: f.fetcher })
        assert.equal(result.version, f.meta.version)
        assert.equal(result.source, f.meta.git_hash)
        assert.equal(result.files.length, f.files.size)
        assert.match(result.manifestSha256, /^[0-9a-f]{64}$/)
        assert.equal(fs.readFileSync(path.join(destination, 'shaders/noisemaker-shaders-core.esm.js'), 'utf8'), f.files.get('noisemaker-shaders-core.esm.js'))
        assert.equal(fs.readFileSync(path.join(destination, 'effects/filter/example.js'), 'utf8'), f.files.get('effects/filter/example.js'))
        assert.ok(f.requests.every(url => url.startsWith('/1.5.36/')), 'all requests must use the exact pinned version')
    } finally { fs.rmSync(destination, { recursive: true, force: true }) }
})

for (const [name, mutate, pattern] of [
    ['a corrupt delivered file', f => f.responses.set('/1.5.36/effects/filter/example.js', 'corrupt'), /digest/],
    ['a missing delivered file', f => f.responses.delete('/1.5.36/effects/filter/example.js'), /HTTP 404/],
    ['a duplicate manifest path', f => f.responses.set('/1.5.36/SHA256SUMS', f.sums + f.sums.split('\n')[0] + '\n'), /duplicate/i],
    ['a malformed manifest line', f => f.responses.set('/1.5.36/SHA256SUMS', f.sums + 'invalid\n'), /manifest/],
    ['a manifest path outside the download', f => f.responses.set('/1.5.36/SHA256SUMS', f.sums + `${'a'.repeat(64)}  ../outside\n`), /path/],
    ['a different effect identity set', f => { f.ids = ['filter/substitute', 'synth/example'] }, /ID set/],
    ['a non-1.x reference', f => { f.version = '2.0.0' }, /1.x/],
    ['a source different from the pinned release', f => { f.source = '2'.repeat(40) }, /source/],
    ['an unidentified source', f => { f.source = '' }, /source/],
]) {
    test(`delivery reference refuses ${name}`, async () => {
        const { fetchDeliveryReference } = await import('./portable-delivery-reference.mjs')
        const f = fixture(), destination = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-'))
        try { mutate(f); await assert.rejects(fetchDeliveryReference(destination, { expectedIds: f.ids, version: f.version, source: f.source, fetcher: f.fetcher }), pattern) }
        finally { fs.rmSync(destination, { recursive: true, force: true }) }
    })
}

test('a failed download drains other in-flight reads before releasing the destination', async () => {
    const { fetchDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const f = fixture(), destination = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-'))
    f.responses.set('/1.5.36/effects/filter/example.js', 'corrupt')
    let pending = 0
    const fetcher = async (url, options) => {
        if (new URL(url).pathname.endsWith('/noisemaker-shaders-core.esm.js')) {
            pending++
            await new Promise(resolve => setTimeout(resolve, 40))
            pending--
        }
        return f.fetcher(url, options)
    }
    try {
        await assert.rejects(fetchDeliveryReference(destination, { expectedIds: f.ids, version: f.version, source: f.source, fetcher }), /digest/)
        assert.equal(pending, 0, 'failed verification must not leave a download writing after rejection')
    } finally {
        await new Promise(resolve => setTimeout(resolve, 60))
        fs.rmSync(destination, { recursive: true, force: true })
    }
})
