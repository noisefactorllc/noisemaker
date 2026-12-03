import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

/** Authenticate already-downloaded, externally built release payloads. */
export function verifyPerformanceArtifacts(directory, source, expectedIds) {
    const root = fs.realpathSync(directory)
    const manifest = fs.readFileSync(path.join(root, 'SHA256SUMS'))
    const files = [], names = new Set()
    for (const line of manifest.toString('utf8').trimEnd().split('\n')) {
        const entry = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
        assert.ok(entry, 'Malformed artifact checksum manifest')
        const [, sha256, name] = entry
        assert.ok(name.split('/').every(part => /^[A-Za-z0-9_.-]+$/.test(part) && !['.', '..'].includes(part)), 'Unsafe artifact path')
        assert.ok(!names.has(name), 'Duplicate artifact path')
        names.add(name)
        const file = fs.realpathSync(path.join(root, /^effects\/[^/]+\/[^/]+\.js$/.test(name) ? name : 'shaders/' + name))
        assert.ok(file.startsWith(root + path.sep), 'Artifact escaped its directory')
        const bytes = fs.readFileSync(file)
        assert.equal(digest(bytes), sha256, 'Artifact digest mismatch: ' + name)
        files.push({ path: name, sha256, bytes: bytes.length })
    }
    for (const name of ['deployment-meta.json', 'effects/manifest.json', 'noisemaker-shaders-core.esm.min.js']) {
        assert.ok(names.has(name), 'Artifact manifest lacks ' + name)
    }
    const metadata = JSON.parse(fs.readFileSync(path.join(root, 'shaders/deployment-meta.json'), 'utf8'))
    assert.equal(metadata.git_hash, source, 'Artifact source differs from the performance reference')
    const ids = files.map(file => /^effects\/([^/]+\/[^/]+)\.js$/.exec(file.path)?.[1]).filter(Boolean).sort()
    assert.deepEqual(ids, [...expectedIds].sort(), 'Artifact ID set differs from the catalog')
    const catalog = JSON.parse(fs.readFileSync(path.join(root, 'shaders/effects/manifest.json'), 'utf8'))
    assert.deepEqual(Object.keys(catalog).sort(), ids, 'Manifest ID set differs from the bundles')
    return { source, version: metadata.version, manifestSha256: digest(manifest), files: files.sort((a, b) => a.path.localeCompare(b.path)) }
}

/** Count shipped minified payloads, keeping effect growth visible independently. */
export function performanceTransfer(artifacts, effectIds) {
    assert.ok(effectIds.length, 'Transfer requires effect bundles')
    const required = ['noisemaker-shaders-core.esm.min.js', ...new Set(effectIds.map(id => 'effects/' + id + '.js'))]
    const files = required.map(name => {
        const entry = artifacts.files.find(file => file.path === name)
        assert.ok(entry && Number.isSafeInteger(entry.bytes) && entry.bytes > 0, 'Missing transfer artifact: ' + name)
        return entry
    })
    const coreBytes = files[0].bytes, effectsBytes = files.slice(1).reduce((total, file) => total + file.bytes, 0)
    return { coreBytes, effectsBytes, totalBytes: coreBytes + effectsBytes, files }
}
