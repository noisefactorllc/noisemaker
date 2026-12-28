import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')
const MAX_FILE_BYTES = 64 * 1024 * 1024

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function ownOr(obj, key, fallback) {
    const value = ownProp(obj, key)
    return value === undefined ? fallback : value
}

function formatLabel(value) {
    try {
        return typeof value === 'symbol' ? Symbol.prototype.toString.call(value) : String(value)
    } catch {
        return '[unprintable]'
    }
}

export const DELIVERY_VERSION = /^2\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-pre\.(?:0|[1-9]\d*))?$/

/** Select the newest prior release that existed when this run began. */
export function mergedDeliveryReference(repo, candidate = 'HEAD', runCreatedAt) {
    if (typeof repo !== 'string' || !repo.trim() || repo.includes('\0')) {
        throw new TypeError('mergedDeliveryReference requires a non-empty repository path without NUL bytes')
    }
    if (typeof candidate !== 'string' || !candidate.trim() || candidate.includes('\0')) {
        throw new TypeError('mergedDeliveryReference requires a non-empty candidate ref without NUL bytes')
    }
    if (candidate.startsWith('-')) {
        throw new RangeError('mergedDeliveryReference candidate must not start with a flag prefix')
    }
    if (runCreatedAt !== undefined) {
        assert.match(runCreatedAt, /^[1-9]\d{0,9}$/, 'Invalid workflow run creation time')
    }
    let repoStat
    try {
        repoStat = fs.statSync(repo)
    } catch {
        throw new Error('mergedDeliveryReference requires an existing repository directory')
    }
    if (!repoStat.isDirectory()) {
        throw new Error('mergedDeliveryReference requires an existing repository directory')
    }
    const git = args => execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
    const head = git(['rev-parse', '--verify', candidate + '^{commit}'])
    // Place a final release above its prereleases, and ignore the candidate's own tag on reruns.
    const tags = git(['-c', 'versionsort.suffix=-pre.', 'for-each-ref', 'refs/tags/v2.*', '--merged', head,
        '--sort=-v:refname', '--format=%(refname:strip=2) %(objecttype) %(taggerdate:unix) %(*objectname)'])
    for (const line of tags.split('\n')) {
        const [tag, type, date, source] = line.split(' ')
        const version = tag.slice(1)
        if (!DELIVERY_VERSION.test(version) || source === head) continue
        // A lightweight tag has no peeled object. Ignore the candidate's own tag on reruns.
        if (type === 'commit' && git(['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']) === head) continue
        assert.ok(type === 'tag' && /^[1-9]\d{0,9}$/.test(date), tag + ' has no release date')
        if (runCreatedAt !== undefined && Number(date) > Number(runCreatedAt)) continue
        assert.match(source, /^[0-9a-f]{40}$/, tag + ' has no release source')
        return { version, source }
    }
    assert.fail('No prior merged 2.x release, fetch the complete release history')
}

/** Verify the immutable 2.x release. */
export async function fetchDeliveryReference(destination, options) {
    if (typeof destination !== 'string' || !destination.trim() || destination.includes('\0')) {
        throw new TypeError('fetchDeliveryReference requires a non-empty destination path without NUL bytes')
    }
    if (!isPlainRecord(options)) {
        throw new TypeError('fetchDeliveryReference requires a plain options object')
    }
    const expectedIds = ownProp(options, 'expectedIds')
    const version = ownProp(options, 'version')
    const source = ownProp(options, 'source')
    const fetcher = ownOr(options, 'fetcher', fetch)
    assert.match(typeof version === 'string' ? version : '', DELIVERY_VERSION, 'The delivery reference must be a 2.x release')
    assert.match(typeof source === 'string' ? source : '', /^[0-9a-f]{40}$/, 'The delivery reference has no source identity')
    if (!Array.isArray(expectedIds)) {
        throw new TypeError('fetchDeliveryReference requires expectedIds to be an array')
    }
    for (let i = 0; i < expectedIds.length; i++) {
        if (!Object.hasOwn(expectedIds, i) || typeof expectedIds[i] !== 'string') {
            throw new TypeError('fetchDeliveryReference expectedIds entries must be strings')
        }
    }
    if (typeof fetcher !== 'function') {
        throw new TypeError('fetchDeliveryReference fetcher must be a function')
    }
    const read = async url => {
        const response = await fetcher(url, { signal: AbortSignal.timeout(60000), redirect: 'error' })
        assert.ok(isPlainRecord(response) && typeof response.arrayBuffer === 'function', `${url}: invalid HTTP response`)
        assert.equal(response.status, 200, `${url}: HTTP ${formatLabel(response.status)}`)
        if (Number(response.headers?.get?.('content-length')) > MAX_FILE_BYTES) {
            await response.body?.cancel?.()
            throw new RangeError(`${url}: delivery file exceeds byte limit`)
        }
        if (response.body?.[Symbol.asyncIterator]) {
            const chunks = []
            let size = 0
            for await (const chunk of response.body) {
                size += chunk.byteLength
                if (size > MAX_FILE_BYTES) throw new RangeError(`${url}: delivery file exceeds byte limit`)
                chunks.push(chunk)
            }
            return Buffer.concat(chunks, size)
        }
        const rawBuf = await response.arrayBuffer()
        if (rawBuf instanceof ArrayBuffer && rawBuf.detached) {
            throw new TypeError(`${url}: HTTP response buffer must not be detached`)
        }
        if (!(rawBuf instanceof ArrayBuffer)) {
            throw new TypeError(`${url}: HTTP response arrayBuffer() must return an ArrayBuffer`)
        }
        if (rawBuf.byteLength > MAX_FILE_BYTES) throw new RangeError(`${url}: delivery file exceeds byte limit`)
        return Buffer.from(rawBuf)
    }
    const { REFERENCE_ORIGIN } = await import('../../scripts/audit-portable-migration.mjs')
    const base = `${REFERENCE_ORIGIN}/${version}/`
    const manifest = await read(`${base}SHA256SUMS`)
    const sums = new Map()
    for (const line of manifest.toString('utf8').trimEnd().split(/\r?\n/)) {
        const entry = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
        assert.ok(entry, 'Malformed delivery manifest line')
        const [, sha256, name] = entry
        assert.ok(name.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part) && !['.', '..'].includes(part)), 'Unsafe delivery manifest path')
        assert.ok(!sums.has(name), `Duplicate delivery manifest path: ${name}`)
        sums.set(name, sha256)
    }
    for (const name of ['deployment-meta.json', 'noisemaker-shaders-core.esm.js', 'effects/manifest.json']) {
        assert.ok(sums.has(name), `The delivery manifest lacks ${name}`)
    }
    const ids = [...sums.keys()].map(name => /^effects\/([^/]+\/[^/]+)\.js$/.exec(name)?.[1]).filter(Boolean).sort()
    assert.equal(new Set(expectedIds).size, expectedIds.length, 'Expected ID set contains duplicates')
    assert.deepEqual(ids, [...expectedIds].sort(), 'The delivered effect ID set differs from the catalog')
    let destStat = null
    try {
        destStat = fs.lstatSync(destination)
    } catch (error) {
        if (!error || error.code !== 'ENOENT') throw error
    }
    if (destStat && !destStat.isDirectory()) {
        throw new Error('The reference destination must be a directory')
    }
    fs.mkdirSync(destination, { recursive: true })
    assert.deepEqual(fs.readdirSync(destination), [], 'The reference destination must be empty')
    const entries = [...sums]
    const files = []
    let next = 0
    let failed = false
    const downloads = await Promise.allSettled(Array.from({ length: 4 }, async () => {
        try {
            while (next < entries.length && !failed) {
                const [name, sha256] = entries[next++]
                const bytes = await read(`${base}${name}`)
                assert.equal(digest(bytes), sha256, `Delivery digest mismatch: ${name}`)
                const relative = name.startsWith('effects/') ? name : path.join('shaders', name)
                const file = path.join(destination, relative)
                fs.mkdirSync(path.dirname(file), { recursive: true })
                fs.writeFileSync(file, bytes)
                files.push({ path: name, sha256, bytes: bytes.length })
            }
        } catch (error) {
            failed = true
            throw error
        }
    }))
    const failure = downloads.find(result => result.status === 'rejected')
    if (failure) throw failure.reason
    const metadata = JSON.parse(fs.readFileSync(path.join(destination, 'shaders/deployment-meta.json'), 'utf8'))
    assert.ok(isPlainRecord(metadata), 'Versioned metadata must be a JSON object')
    assert.equal(ownProp(metadata, 'version'), version, 'Versioned metadata differs from the pinned release')
    assert.equal(ownProp(metadata, 'git_hash'), source, 'Versioned source differs from the pinned release')
    const catalog = JSON.parse(fs.readFileSync(path.join(destination, 'effects/manifest.json'), 'utf8'))
    assert.ok(isPlainRecord(catalog), 'The delivered manifest must be a JSON object')
    assert.deepEqual(Object.keys(catalog).sort(), ids, 'The delivered manifest ID set differs from its effect bundles')
    return { version, source, effectIds: ids, manifestSha256: digest(manifest),
        files: files.sort((a, b) => a.path.localeCompare(b.path)) }
}
