import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'

import * as pkgPortable from '../../scripts/package-portable.mjs'
const { collectionPackage, zipEntries } = pkgPortable
import {
    createStaticServer,
    parseServerPort,
    safeJoin,
} from '../scripts/serve.js'
import {
    collectPinCases,
    parseRunPinChecksArgs,
    runPinChecks,
} from '../scripts/run-pin-checks.mjs'

function requestHttp(port, method, reqPath) {
    return new Promise((resolve, reject) => {
        const req = http.request({ host: '127.0.0.1', port, method, path: reqPath }, (res) => {
            const chunks = []
            res.on('data', (chunk) => chunks.push(chunk))
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: Buffer.concat(chunks).toString('utf8'),
            }))
        })
        req.on('error', reject)
        req.end()
    })
}

test('package-portable validates CLI flags, safe collection func names, and ZIP entry names', () => {
    assert.equal(typeof pkgPortable.parsePackagePortableArgs, 'function')
    assert.throws(() => pkgPortable.parsePackagePortableArgs('not-an-array'), TypeError)
    assert.throws(() => pkgPortable.parsePackagePortableArgs(['--unknown']), /Unknown option/)
    assert.throws(() => pkgPortable.parsePackagePortableArgs(['a', 'b', 'c']), /extra argument/i)
    const parsed = pkgPortable.parsePackagePortableArgs(['my-dir', 'out.zip'])
    assert.ok(parsed.effectPath.endsWith('my-dir'))
    assert.ok(parsed.outputPath.endsWith('out.zip'))

    assert.throws(() => collectionPackage('', '/example/out'), TypeError)
    assert.throws(() => collectionPackage('/example/in', ''), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pkg-portable-guard-'))
    try {
        const sample = path.join(tmp, 'sample.txt')
        fs.writeFileSync(sample, 'hello')

        assert.throws(() => zipEntries([null]), TypeError)
        assert.throws(() => zipEntries([['', sample]]), /Invalid ZIP entry/)
        assert.throws(() => zipEntries([['../escape.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['/abs.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['dir\\file.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['dup.txt', sample], ['dup.txt', sample]]), /Duplicate ZIP entry/)
        assert.throws(() => zipEntries([['__proto__/evil.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['prototype/evil.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['constructor/evil.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['bad\x01name.txt', sample]]), /Unsafe ZIP entry/)
        assert.throws(() => zipEntries([['dir.txt', tmp]]), /must be a regular file/)
        assert.throws(() => pkgPortable.packageEntries(sample), /Effect directory not found/)

        const dirDefColl = path.join(tmp, 'dir-def-coll')
        fs.mkdirSync(path.join(dirDefColl, ['definition', 'json'].join('.')), { recursive: true })
        assert.throws(() => collectionPackage(dirDefColl, path.join(tmp, 'out-dir-def')), /must be a regular file/)

        const validFx = path.join(tmp, 'valid-fx')
        fs.mkdirSync(path.join(validFx, 'glsl'), { recursive: true })
        fs.writeFileSync(path.join(validFx, 'glsl', 'main.glsl'), 'void main() {}')
        const outDir = path.join(tmp, 'existing-out-dir')
        fs.mkdirSync(outDir)
        assert.throws(() => pkgPortable.packagePortable(validFx, outDir), /Output path must not be a directory/)

        const badColl = path.join(tmp, 'bad-coll')
        fs.mkdirSync(badColl)
        const defName = ['definition', 'json'].join('.')
        fs.writeFileSync(path.join(badColl, defName), JSON.stringify({
            namespace: 'nano',
            func: '../../escape',
            passes: { specimen: { program: 'nano../../escape' } },
            defaultProgram: 'search nano\n../../escape()',
        }))
        assert.throws(() => collectionPackage(badColl, path.join(tmp, 'out')), /valid func/)
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('serve.js guards empty base paths, Symbol ports, invalid rootDir, and non-GET/HEAD methods', async () => {
    assert.throws(() => parseServerPort(Symbol('port')), RangeError)
    assert.throws(() => parseServerPort({}), RangeError)
    assert.equal(safeJoin('', 'index.html'), null)
    assert.equal(safeJoin('   ', 'index.html'), null)
    assert.throws(() => createStaticServer(''), TypeError)
    assert.throws(() => createStaticServer(null), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'serve-guard-'))
    const indexFile = path.join(tmp, 'index.html')
    fs.writeFileSync(indexFile, '<h1>ok</h1>')
    assert.throws(() => createStaticServer(indexFile), /requires an existing root directory/)
    assert.throws(() => createStaticServer(path.join(tmp, 'missing-dir')), /requires an existing root directory/)
    assert.throws(() => parseServerPort(undefined, 4173n), /4173n/)
    const server = createStaticServer(tmp)
    try {
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
        const { port } = server.address()

        const postRes = await requestHttp(port, 'POST', '/index.html')
        assert.equal(postRes.status, 405)
        assert.equal(postRes.headers.allow, 'GET, HEAD')

        const headRes = await requestHttp(port, 'HEAD', '/index.html')
        assert.equal(headRes.status, 200)
        assert.equal(headRes.body, '')

        const getRes = await requestHttp(port, 'GET', '/index.html')
        assert.equal(getRes.status, 200)
        assert.equal(getRes.body, '<h1>ok</h1>')
    } finally {
        await new Promise((resolve) => server.close(resolve))
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('run-pin-checks validates non-array args, empty paths, null options, and ignores .json directories', () => {
    assert.throws(() => parseRunPinChecksArgs('not-an-array'), TypeError)
    assert.throws(() => parseRunPinChecksArgs(null), TypeError)
    assert.throws(() => collectPinCases('', '/example/b'), TypeError)
    assert.throws(() => collectPinCases('/example/a', ''), TypeError)
    assert.throws(() => runPinChecks(null), TypeError)
    assert.throws(() => runPinChecks([]), TypeError)
    assert.throws(() => runPinChecks({ toolPath: '' }), TypeError)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-checks-guard-'))
    try {
        const casesDir = path.join(tmp, 'cases')
        const baseDir = path.join(tmp, 'baselines')
        fs.mkdirSync(path.join(casesDir, 'fake.json'), { recursive: true })
        fs.writeFileSync(path.join(casesDir, 'real.json'), '{}')
        fs.mkdirSync(baseDir, { recursive: true })

        const cases = collectPinCases(casesDir, baseDir)
        assert.deepEqual(cases.map((c) => c.name), ['real'])
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('run-pin-checks ignores empty-stem .json files, rejects directory baselines without spawning tool, and rejects non-file toolPath', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-checks-hardening-'))
    try {
        const casesDir = path.join(tmp, 'cases')
        const baseDir = path.join(tmp, 'baselines')
        const markerPath = path.join(tmp, 'spawned.txt')
        const fakeTool = path.join(tmp, 'fake-tool.mjs')
        const toolDir = path.join(tmp, 'tool-dir')
        fs.mkdirSync(casesDir, { recursive: true })
        fs.mkdirSync(baseDir, { recursive: true })
        fs.mkdirSync(toolDir, { recursive: true })

        fs.writeFileSync(path.join(casesDir, '.json'), '{}')
        fs.writeFileSync(path.join(casesDir, 'dirbase.json'), '{}')
        fs.mkdirSync(path.join(baseDir, 'dirbase.pin.json'), { recursive: true })
        fs.writeFileSync(
            fakeTool,
            `import fs from 'node:fs'\nfs.writeFileSync(${JSON.stringify(markerPath)}, 'spawned')\n`,
        )

        // Empty-stem '.json' file must be skipped by collectPinCases.
        const cases = collectPinCases(casesDir, baseDir)
        assert.deepEqual(cases.map((c) => c.name), ['dirbase'])

        // Directory baseline must count as missing baseline and must not spawn toolPath.
        const summary = runPinChecks({ casesRoot: casesDir, baselinesRoot: baseDir, toolPath: fakeTool })
        assert.deepEqual(summary, { total: 1, failed: 1 })
        assert.equal(fs.existsSync(markerPath), false)

        // When a regular baseline exists, a directory or missing toolPath must fail fast.
        fs.writeFileSync(path.join(casesDir, 'realcase.json'), '{}')
        fs.writeFileSync(path.join(baseDir, 'realcase.pin.json'), '{}')
        assert.throws(
            () => runPinChecks({ casesRoot: casesDir, baselinesRoot: baseDir, toolPath: toolDir }),
            /not a regular file/,
        )
        assert.throws(
            () => runPinChecks({ casesRoot: casesDir, baselinesRoot: baseDir, toolPath: path.join(tmp, 'missing-tool.mjs') }),
            /not a regular file/,
        )
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
