import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const GEN_PATH = path.join(REPO_ROOT, 'share/meshes/generate.cjs')
const BENCH_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts/prepare-matched-particle-benchmark.mjs')).href

test('share/meshes/generate.cjs guards direct entry and validates CLI args and mesh geometry', () => {
    const probe = spawnSync(
        process.execPath,
        ['-e', `const m = require(${JSON.stringify(GEN_PATH)}); process.stdout.write(typeof m.toOBJ + ':' + typeof m.parseArgs)`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `requiring generate.cjs must not execute main(): ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function')

    const { parseArgs, toOBJ } = require(GEN_PATH)
    assert.throws(() => parseArgs('bad'), TypeError)
    assert.throws(() => parseArgs(['--out', '--other']), /--out/i)
    assert.throws(() => parseArgs(['--out', '/tmp/a', '--out', '/tmp/b']), /Duplicate|--out/i)
    assert.throws(() => parseArgs(['--out', '/tmp/bad\0dir']), /NUL/i)

    assert.throws(() => toOBJ(null, 'cube'), TypeError)
    assert.throws(() => toOBJ({ positions: [0, 0, 0], normals: [0, 0, 1], uvs: [0, 0], indices: [0, 0, 0] }, 'cube\nv 1 2 3'), /name|line/i)
    assert.throws(() => toOBJ({ positions: [Number.NaN, 0, 0], normals: [0, 0, 1], uvs: [0, 0], indices: [0, 0, 0] }, 'cube'), /finite/i)
    assert.throws(() => toOBJ({ positions: [0, 0, 0], normals: [0, 0, 1], uvs: [0, 0], indices: [0, 1, 2] }, 'cube'), /index|range/i)
})

test('prepare-matched-particle-benchmark.mjs guards direct entry and validates CLI args', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(BENCH_URL)}).then((m) => process.stdout.write(typeof m.parseBenchmarkArgs + ':' + typeof m.replaceOnce))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing prepare-matched-particle-benchmark.mjs must not run CLI: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function')

    const { parseBenchmarkArgs, replaceOnce } = await import(BENCH_URL)
    assert.throws(() => parseBenchmarkArgs('bad'), TypeError)
    assert.throws(() => parseBenchmarkArgs(['only-one']), /Usage|configPath|outputPath/i)
    assert.throws(() => parseBenchmarkArgs(['a', 'b', 'extra']), /Unexpected|extra/i)
    assert.throws(() => parseBenchmarkArgs(['cfg\0bad', 'out']), /NUL/i)
    assert.throws(() => parseBenchmarkArgs(['cfg', 'out\0bad']), /NUL/i)
    assert.throws(() => replaceOnce(null, 'a', 'b'), TypeError)
})
