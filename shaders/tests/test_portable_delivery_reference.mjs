import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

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

function releaseHistory() {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-history-'))
    const git = (...args) => execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    git('init', '--initial-branch=main')
    git('config', 'user.name', 'Release fixture')
    git('config', 'user.email', 'release-fixture@example.invalid')
    const commit = name => {
        git('-c', 'commit.gpgsign=false', 'commit', '--allow-empty', '-m', name)
        return git('rev-parse', 'HEAD')
    }
    const old = { version: '1.5.9', source: commit('old release') }
    git('tag', `v${old.version}`)
    const current = { version: '1.5.10', source: commit('merged release') }
    git('-c', 'tag.gpgSign=false', 'tag', '-a', `v${current.version}`, '-m', 'annotated release')
    commit('unreleased changes')
    git('tag', 'v1.6.0-pre.1')
    return { directory, git, old, current }
}

test('the delivery pin rejects an older release even though its source is still merged', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const history = releaseHistory()
    try {
        history.git('merge-base', '--is-ancestor', history.old.source, 'HEAD')
        assert.throws(() => verifyMergedDeliveryReference(history.directory, history.old), /newest merged stable 1.x release/)
    } finally { fs.rmSync(history.directory, { recursive: true, force: true }) }
})

test('the delivery pin uses numeric release order and peels annotated tags, ignoring prereleases', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const history = releaseHistory()
    try {
        assert.deepEqual(verifyMergedDeliveryReference(history.directory, history.current), history.current)
        assert.throws(() => verifyMergedDeliveryReference(history.directory, { ...history.current, source: history.old.source }), /tag source/)
    } finally { fs.rmSync(history.directory, { recursive: true, force: true }) }
})

test('a tag added to merged history after run creation cannot change the delivery pin', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const { directory, git, old, current } = releaseHistory()
    try {
        const tagged = git('tag', '--list', 'v' + current.version, '--format=%(taggerdate:unix)')
        const before = String(Number(tagged) - 1)
        const verify = (pin, cutoff) => verifyMergedDeliveryReference(directory, pin, 'HEAD', cutoff)
        assert.deepEqual(verify(old, before), old)
        assert.throws(() => verify(current, before), /newest merged stable/)
        assert.throws(() => verify(old, tagged), /newest merged stable/)
        assert.deepEqual(verify(current, tagged), current)
        assert.throws(() => verify({ ...current, source: old.source }, tagged), /tag source/)
        for (const invalid of ['', '0', 'now', '123.4']) {
            assert.throws(() => verify(current, invalid), /run creation time/)
        }
    } finally { fs.rmSync(directory, { recursive: true, force: true }) }
})

test('a newer release outside the candidate ancestry does not replace its merged reference', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const history = releaseHistory()
    try {
        assert.deepEqual(verifyMergedDeliveryReference(history.directory, history.old, history.old.source), history.old)
    } finally { fs.rmSync(history.directory, { recursive: true, force: true }) }
})

test('the delivery pin fails closed if stable release tags are unavailable', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const history = releaseHistory()
    try {
        history.git('tag', '-d', `v${history.old.version}`, `v${history.current.version}`)
        assert.throws(() => verifyMergedDeliveryReference(history.directory, history.current), /No merged stable 1.x release tag/)
    } finally { fs.rmSync(history.directory, { recursive: true, force: true }) }
})

test('the checked-in delivery reference equals the newest merged stable 1.x release', async () => {
    const { verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const root = fileURLToPath(new URL('../../', import.meta.url))
    const pinned = JSON.parse(fs.readFileSync(path.join(root, 'shaders/tests/fixtures/portable/delivery-reference.json'), 'utf8'))
    const verified = verifyMergedDeliveryReference(root, pinned, 'HEAD', process.env.NOISEMAKER_RUN_CREATED_AT)
    assert.deepEqual(verified, pinned)
})

test('delivery reference guards Symbol pinned.version, malformed responses, non-object JSON roots, and inherited metadata', async () => {
    const { fetchDeliveryReference, verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const history = releaseHistory()
    try {
        assert.throws(
            () => verifyMergedDeliveryReference(history.directory, { ...history.current, version: Symbol('1.5.10') }),
            err => err instanceof assert.AssertionError && /newest merged stable 1\.x release/.test(err.message),
        )
    } finally { fs.rmSync(history.directory, { recursive: true, force: true }) }

    for (const badResponse of [null, { status: 200 }]) {
        const f = fixture(), destination = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-'))
        try {
            await assert.rejects(
                fetchDeliveryReference(destination, {
                    expectedIds: f.ids,
                    version: f.version,
                    source: f.source,
                    fetcher: async () => badResponse,
                }),
                err => err instanceof assert.AssertionError && /invalid HTTP response/.test(err.message),
            )
        } finally { fs.rmSync(destination, { recursive: true, force: true }) }
    }

    const withOverride = (fileName, body, expectedPattern) => async () => {
        const f = fixture(), destination = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-reference-'))
        f.files.set(fileName, body)
        const sums = [...f.files].map(([name, content]) => `${crypto.createHash('sha256').update(content).digest('hex')}  ${name}`).join('\n') + '\n'
        f.responses.set('/1.5.36/SHA256SUMS', sums)
        f.responses.set(`/1.5.36/${fileName}`, body)
        try {
            await assert.rejects(
                fetchDeliveryReference(destination, { expectedIds: f.ids, version: f.version, source: f.source, fetcher: f.fetcher }),
                err => err instanceof assert.AssertionError && expectedPattern.test(err.message),
            )
        } finally { fs.rmSync(destination, { recursive: true, force: true }) }
    }

    await withOverride('deployment-meta.json', 'null', /Versioned metadata must be a JSON object/)()
    await withOverride('deployment-meta.json', '[]', /Versioned metadata must be a JSON object/)()
    await withOverride('effects/manifest.json', 'null', /delivered manifest must be a JSON object/)()
    await withOverride('effects/manifest.json', '[]', /delivered manifest must be a JSON object/)()

    Object.defineProperty(Object.prototype, 'version', { value: '1.5.36', configurable: true })
    Object.defineProperty(Object.prototype, 'git_hash', { value: '1'.repeat(40), configurable: true })
    try {
        await withOverride('deployment-meta.json', '{}', /Versioned metadata differs/)()
    } finally {
        delete Object.prototype.version
        delete Object.prototype.git_hash
    }
})

test('delivery reference guards non-directory repo/destination, unprintable status, array response, and detached/invalid buffers', async () => {
    const { fetchDeliveryReference, verifyMergedDeliveryReference } = await import('./portable-delivery-reference.mjs')
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-ref-guards-'))
    const regularFile = path.join(tmpDir, 'file.txt')
    fs.writeFileSync(regularFile, 'hello')
    const missingDir = path.join(tmpDir, 'does-not-exist')
    const pinned = { version: '1.5.10', source: '1'.repeat(40) }
    try {
        // Regular file or missing path for repo rejected before spawning git
        assert.throws(
            () => verifyMergedDeliveryReference(regularFile, pinned),
            { name: 'Error', message: /verifyMergedDeliveryReference requires an existing repository directory/ },
        )
        assert.throws(
            () => verifyMergedDeliveryReference(missingDir, pinned),
            { name: 'Error', message: /verifyMergedDeliveryReference requires an existing repository directory/ },
        )

        const f = fixture()
        // Array response rejected cleanly
        const arrayResp = Object.assign([], { status: 200, arrayBuffer: async () => new ArrayBuffer(0) })
        await assert.rejects(
            () => fetchDeliveryReference(path.join(tmpDir, 'out1'), {
                expectedIds: f.ids, version: f.version, source: f.source, fetcher: async () => arrayResp,
            }),
            err => err instanceof assert.AssertionError && /invalid HTTP response/.test(err.message),
        )
        // Null-proto, throwing-toString, and Symbol HTTP status formatted safely
        const nullProto = Object.create(null)
        const throwing = { toString() { throw new Error('boom') } }
        for (const [badStatus, expectedMsg] of [
            [nullProto, /HTTP \[unprintable\]/],
            [throwing, /HTTP \[unprintable\]/],
            [Symbol('404'), /HTTP Symbol\(404\)/],
        ]) {
            await assert.rejects(
                () => fetchDeliveryReference(path.join(tmpDir, 'out2'), {
                    expectedIds: f.ids,
                    version: f.version,
                    source: f.source,
                    fetcher: async () => ({ status: badStatus, arrayBuffer: async () => new ArrayBuffer(0) }),
                }),
                err => err instanceof assert.AssertionError && expectedMsg.test(err.message),
            )
        }
        // Detached ArrayBuffer and non-ArrayBuffer body rejected with explicit TypeError
        const detachedAb = new ArrayBuffer(8)
        structuredClone(detachedAb, { transfer: [detachedAb] })
        await assert.rejects(
            () => fetchDeliveryReference(path.join(tmpDir, 'out3'), {
                expectedIds: f.ids,
                version: f.version,
                source: f.source,
                fetcher: async () => ({ status: 200, arrayBuffer: async () => detachedAb }),
            }),
            { name: 'TypeError', message: /HTTP response buffer must not be detached/ },
        )
        await assert.rejects(
            () => fetchDeliveryReference(path.join(tmpDir, 'out4'), {
                expectedIds: f.ids,
                version: f.version,
                source: f.source,
                fetcher: async () => ({ status: 200, arrayBuffer: async () => null }),
            }),
            { name: 'TypeError', message: /HTTP response arrayBuffer\(\) must return an ArrayBuffer/ },
        )
        // File-backed destination rejected cleanly instead of raw EEXIST
        await assert.rejects(
            () => fetchDeliveryReference(regularFile, {
                expectedIds: f.ids, version: f.version, source: f.source, fetcher: f.fetcher,
            }),
            { name: 'Error', message: /The reference destination must be a directory/ },
        )
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true })
    }
})
