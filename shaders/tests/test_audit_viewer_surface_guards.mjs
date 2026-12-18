import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..', '..')

function rawHttpRequest(port, method, rawPath) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: rawPath }, (res) => {
            const chunks = []
            res.on('data', (chunk) => chunks.push(chunk))
            res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') }))
        })
        req.on('error', reject)
        req.end()
    })
}

test('scripts/audit-portable-migration.mjs exports parseArgs, supports --help, prevents flag stealing, and guards tar/sums inputs', async () => {
    const help = spawnSync(process.execPath, ['scripts/audit-portable-migration.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const stolen = spawnSync(process.execPath, ['scripts/audit-portable-migration.mjs', '--record', '--effects', 'synth/noise', '--commit', '--reason', 'x'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(stolen.status, 2)
    assert.match(stolen.stderr, /--commit/)

    const mod = await import('../../scripts/audit-portable-migration.mjs')
    assert.equal(typeof mod.parseArgs, 'function')
    assert.deepEqual(mod.parseArgs(['--help']), { help: true })
    assert.throws(() => mod.parseArgs('bad'), TypeError)
    assert.throws(() => mod.parseArgs(['--realms', '--versions', '--record']), /--versions/)
    assert.throws(() => mod.parseArgs(['--record', '--reference', '1.0.0', '--reference', '1.0.1']), /Duplicate/)

    assert.throws(() => mod.referenceIdsFromSums(null), TypeError)
    assert.throws(() => mod.extractTarArchive(null, os.tmpdir()), TypeError)
    assert.throws(() => mod.extractTarArchive(Buffer.alloc(0), ''), TypeError)
})

test('scripts/lib/portable-viewer-server.mjs rejects non-GET/HEAD with 405 and confines resolved files with realpathSync', async () => {
    const mod = await import('../../scripts/lib/portable-viewer-server.mjs')
    assert.equal(typeof mod.resolveServedFile, 'function')
    assert.equal(mod.resolveServedFile('/../../etc/passwd'), null)
    assert.equal(mod.resolveServedFile('/%E0%A4%A'), null)
    const pkgPath = mod.resolveServedFile('/package.json')
    assert.ok(pkgPath && pkgPath === fs.realpathSync(path.join(repoRoot, 'package.json')))

    const { server, port } = await mod.startPortableViewerServer()
    try {
        const postRes = await rawHttpRequest(port, 'POST', '/package.json')
        assert.equal(postRes.status, 405)

        const headRes = await rawHttpRequest(port, 'HEAD', '/package.json')
        assert.equal(headRes.status, 200)
        assert.equal(headRes.body, '')

        const getRes = await rawHttpRequest(port, 'GET', '/package.json')
        assert.equal(getRes.status, 200)
        assert.ok(getRes.body.includes('"name"'))
    } finally {
        await new Promise((resolve) => server.close(resolve))
    }
})

test('shaders/scripts/check-scene-composition-surface.mjs supports --help, rejects duplicate flags, and guards null args', async () => {
    const help = spawnSync(process.execPath, ['shaders/scripts/check-scene-composition-surface.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const bad = spawnSync(process.execPath, ['shaders/scripts/check-scene-composition-surface.mjs', '--bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(bad.status, 2)
    assert.match(bad.stderr, /Usage:/)

    const mod = await import('../scripts/check-scene-composition-surface.mjs')
    assert.deepEqual(mod.parseSurfaceCheckArgs(['--help']), { help: true })
    assert.throws(() => mod.parseSurfaceCheckArgs(['--feature', 'fog', '--feature', 'all']), /Duplicate/)
    assert.throws(() => mod.runSceneCompositionSurfaceCheck(null), TypeError)
    assert.throws(() => mod.runSceneCompositionSurfaceCheck({ feature: null }), TypeError)
})
