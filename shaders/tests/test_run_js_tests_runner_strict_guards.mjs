import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const RUNNER_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts/run-js-tests.js')).href

test('scripts/run-js-tests.js guards direct entry, slices process.argv, and rejects malformed shard specs', async () => {
    const probe = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `import(${JSON.stringify(RUNNER_URL)}).then((m) => process.stdout.write(typeof m.parseRunnerFlags + ':' + typeof m.shardSpec + ':' + typeof m.isDirectEntry))`],
        { encoding: 'utf8', timeout: 10000 }
    )
    assert.equal(probe.status, 0, `importing scripts/run-js-tests.js must not execute tests: ${probe.stderr}`)
    assert.equal(probe.stdout.trim(), 'function:function:function')

    const { parseRunnerFlags, shardSpec } = await import(RUNNER_URL)
    assert.throws(() => parseRunnerFlags(null), TypeError)
    assert.deepEqual(
        parseRunnerFlags(['--skip-parity', '--skip-docs', '--test-name-pattern=foo']),
        { skipParity: true, skipDocs: true, forwardedArgs: ['--test-name-pattern=foo'] }
    )
    assert.deepEqual(parseRunnerFlags([]), { skipParity: false, skipDocs: false, forwardedArgs: [] })

    assert.equal(shardSpec({}), null)
    assert.deepEqual(shardSpec({ NM_SHARD_COUNT: '4', NM_SHARD_INDEX: '2' }), { count: 4, index: 2 })
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '4' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_INDEX: '0' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '4abc', NM_SHARD_INDEX: '0' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '0', NM_SHARD_INDEX: '0' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '2' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '-1' }), RangeError)
})
