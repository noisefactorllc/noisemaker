import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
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

test('shaders/scripts/wide-gamut-corpus.mjs validates CLI flags, requires --programs on list, and guards pure helpers', async () => {
    const help = spawnSync(process.execPath, ['shaders/scripts/wide-gamut-corpus.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const missingPrograms = spawnSync(process.execPath, ['shaders/scripts/wide-gamut-corpus.mjs', 'list', '--w', 'abc', '--gpu', 'test'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(missingPrograms.status, 2)
    assert.match(missingPrograms.stderr, /--programs/)

    const unknownFlag = spawnSync(process.execPath, ['shaders/scripts/wide-gamut-corpus.mjs', 'banding', '--backnd', 'webgl2'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(unknownFlag.status, 2)
    assert.match(unknownFlag.stderr, /Unknown|--backnd/)

    const stolenFlag = spawnSync(process.execPath, ['shaders/scripts/wide-gamut-corpus.mjs', 'banding', '--only', '--backend', 'webgl2'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(stolenFlag.status, 2)
    assert.match(stolenFlag.stderr, /--only/)

    const mod = await import('../scripts/wide-gamut-corpus.mjs')
    assert.deepEqual(mod.parseCliArgs(['--help']), { help: true })
    assert.equal(mod.parseCliArgs(['p3check', '--backend', 'webgl2', '--check', '--headed']).backend, 'webgl2')
    assert.throws(() => mod.parseCliArgs(['matrix', '--extra']), /Unknown/)
    assert.throws(() => mod.parseCliArgs(['cases', '--programs']), /--programs/)
    assert.throws(() => mod.parseCliArgs(['list', '--w', 'abc', '--gpu', 'g']), /--programs/)
    assert.throws(() => mod.parseCliArgs(['p3check', '--backend', 'metal']), /webgpu|webgl2/)

    assert.throws(() => mod.listPrograms('curated', null), TypeError)
    assert.throws(() => mod.listPrograms('curated', {}), TypeError)
    assert.throws(() => mod.programCase('classic', 'k', null, {}), TypeError)
    assert.throws(() => mod.programCase('classic', 'k', { dsl: 42 }, {}), TypeError)
    assert.throws(() => mod.frameRecord('readPixels', 0, 2, new Uint8Array(0)), /positive integer|dimensions/i)
    assert.throws(() => mod.frameRecord('readPixels', 2, 2, new Uint8Array(4)), /length/i)
    assert.throws(() => mod.frameRecord('readPixels', 1, 1, null), TypeError)
})

test('shaders/scripts/framing-corpus.mjs validates CLI args and checkFixture uses own-property inventory lookup', async () => {
    const help = spawnSync(process.execPath, ['shaders/scripts/framing-corpus.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const unknownOnCheck = spawnSync(process.execPath, ['shaders/scripts/framing-corpus.mjs', 'check', '--bogus'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(unknownOnCheck.status, 2)
    assert.match(unknownOnCheck.stderr, /Unknown|--bogus/)

    const stolenFlag = spawnSync(process.execPath, ['shaders/scripts/framing-corpus.mjs', 'verify', '--ports', '--noisedeck', '/example/nd'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(stolenFlag.status, 2)
    assert.match(stolenFlag.stderr, /--ports/)

    const mod = await import('../scripts/framing-corpus.mjs')
    assert.deepEqual(mod.parseCliArgs(['--help']), { help: true })
    assert.deepEqual(mod.parseCliArgs(['check']), { help: false, command: 'check', flags: {} })
    assert.throws(() => mod.parseCliArgs(['check', 'extra']), /Unexpected|Unknown/)
    assert.throws(() => mod.parseCliArgs(['cases', '--ports', '/example/p']), /--noisedeck/)

    // Prototype key bug: 'toString' must be reported as "not in the inventory", not treated as present via prototype chain.
    const dsl = 'search synth, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)\n'
    const digest = mod.sha256(dsl)
    const problems = mod.checkFixture(
        {
            inventory: { ids: {} },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: ['pointsRender'],
                ids: [{ id: 'toString' }],
            }],
        },
        () => dsl,
        () => ['a.dsl']
    )
    assert.ok(problems.includes('toString is not in the inventory'), `expected own-property missing inventory error, got: ${problems.join('; ')}`)
    assert.throws(() => mod.checkFixture(null, () => null, () => []), TypeError)
    assert.throws(() => mod.checkFixture({}, null, () => []), TypeError)
})

test('shaders/scripts/pin-effect-pixels.mjs validates CLI args (rejecting --out + --check and unknown flags) and hardens bundle HTTP server', async () => {
    const help = spawnSync(process.execPath, ['shaders/scripts/pin-effect-pixels.mjs', '--help'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(help.status, 0, help.stderr)
    assert.match(help.stdout, /Usage:/)

    const unknownFlag = spawnSync(process.execPath, ['shaders/scripts/pin-effect-pixels.mjs', '--case', 'a.json', '--check', 'b.json', '--backnd', 'webgl2'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(unknownFlag.status, 2)
    assert.match(unknownFlag.stderr, /Unknown|--backnd/)

    const bothOutAndCheck = spawnSync(process.execPath, ['shaders/scripts/pin-effect-pixels.mjs', '--case', 'a.json', '--out', 'o.json', '--check', 'c.json'], { cwd: repoRoot, encoding: 'utf8', timeout: 15000 })
    assert.equal(bothOutAndCheck.status, 2)
    assert.match(bothOutAndCheck.stderr, /Usage:/)

    const mod = await import('../scripts/pin-effect-pixels.mjs')
    assert.equal(mod.parsePinCliArgs(['--help']).help, true)
    assert.throws(() => mod.parsePinCliArgs(['--case', 'a.json', '--out', 'o.json', '--check', 'c.json']), /--out.*--check|Usage/)
    assert.throws(() => mod.parsePinCliArgs(['--case', 'a.json', '--check', 'c.json', '--bogus']), /Unknown|--bogus/)
    assert.throws(() => mod.parsePinCliArgs(['--case', 'a.json', '--entries', 'synth/noise', '--pins']), /--pins: no value given/)

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pin-serve-guard-'))
    const checkout = path.join(tmp, 'checkout')
    const bundles = path.join(tmp, 'bundles')
    fs.mkdirSync(checkout, { recursive: true })
    fs.mkdirSync(bundles, { recursive: true })
    fs.writeFileSync(path.join(checkout, 'ok.json'), '{"ok":true}\n')
    fs.writeFileSync(path.join(bundles, 'bundle.js'), 'export const x = 1\n')
    fs.writeFileSync(path.join(tmp, 'outside.txt'), 'secret\n')

    assert.equal(mod.resolveServedPath(checkout, '../outside.txt'), null)
    assert.equal(mod.resolveServedPath(checkout, 'ok.json\0.txt'), null)
    assert.equal(mod.resolveServedPath(checkout, 'ok.json'), fs.realpathSync(path.join(checkout, 'ok.json')))

    const { server, url } = await mod.serveCheckoutAndBundles(checkout, bundles)
    const port = Number(new URL(url).port)
    try {
        const badEncoding = await rawHttpRequest(port, 'GET', '/%E0%A4%A')
        assert.equal(badEncoding.status, 400)

        const badMethod = await rawHttpRequest(port, 'POST', '/ok.json')
        assert.equal(badMethod.status, 405)

        const traversal = await rawHttpRequest(port, 'GET', '/../outside.txt')
        assert.equal(traversal.status, 404)

        const okGet = await rawHttpRequest(port, 'GET', '/ok.json')
        assert.equal(okGet.status, 200)
        assert.equal(okGet.body, '{"ok":true}\n')

        const okBundle = await rawHttpRequest(port, 'GET', '/__bundles/bundle.js')
        assert.equal(okBundle.status, 200)
        assert.equal(okBundle.body, 'export const x = 1\n')

        const okHead = await rawHttpRequest(port, 'HEAD', '/ok.json')
        assert.equal(okHead.status, 200)
        assert.equal(okHead.body, '')
    } finally {
        await new Promise((resolve) => server.close(resolve))
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})
