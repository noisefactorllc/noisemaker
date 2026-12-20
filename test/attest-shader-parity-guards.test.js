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
