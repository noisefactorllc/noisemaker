import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const RUNNER_URL = pathToFileURL(path.join(REPO_ROOT, 'scripts/run-js-tests.js')).href

test('runner distinguishes empty shards from missing coverage and splits changed lines', async () => {
    const run = changed => spawnSync(process.execPath, [
        '--input-type=module', '-e',
        `import { runTests } from ${JSON.stringify(RUNNER_URL)}; runTests([{ file: 'shaders/tests/test_loop_seam_manifest_guards.mjs', index: 0 }])`,
    ], {
        cwd: REPO_ROOT, encoding: 'utf8', timeout: 10000,
        env: { ...process.env, NM_CHANGED_FILES: changed, NM_SHARD_COUNT: '2', NM_SHARD_INDEX: '1' },
    })
    const missing = run('unmapped-asset.bin')
    assert.equal(missing.status, 1)
    assert.match(missing.stderr, /no test module exercises/)
    const dotfile = run('.unmapped-dotfile')
    assert.equal(dotfile.status, 1)
    assert.match(dotfile.stderr, /no test module exercises/)
    const stem = run('scripts/fixture/parseInteger.mjs')
    assert.equal(stem.status, 0, stem.stderr)
    assert.match(stem.stdout, /0 of 1 test modules, shard 1\/2/)
    const empty = run('./scripts/run-js-tests.js')
    assert.equal(empty.status, 0, empty.stderr)
    assert.match(empty.stdout, /0 of 1 test modules, shard 1\/2/)
    const { parseChangedPaths } = await import(RUNNER_URL)
    assert.deepEqual(parseChangedPaths('./a.js\rb.js\r\n./c.js\nd.js'), ['a.js', 'b.js', 'c.js', 'd.js'])
})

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

test('parseRunnerFlags rejects sparse arrays under Array.prototype pollution and NUL-byte arguments', async () => {
    const { parseRunnerFlags } = await import(RUNNER_URL)
    const sparse = []
    sparse.length = 1
    Object.defineProperty(Array.prototype, 0, {
        value: '--skip-parity',
        configurable: true,
        writable: true,
    })
    try {
        assert.throws(() => parseRunnerFlags(sparse), TypeError)
    } finally {
        delete Array.prototype[0]
    }
    assert.throws(() => parseRunnerFlags(['--test-name-pattern=foo\0bar']), TypeError)
    assert.throws(() => parseRunnerFlags(['--skip-parity\0']), TypeError)
})

test('parseChangedPaths uses repository paths for the runner and individual test modules', async () => {
    const { parseChangedPaths } = await import(RUNNER_URL)
    const module = 'test/cli.test.js'
    for (const runner of [
        './scripts/run-js-tests.js',
        'test/../scripts/run-js-tests.js',
        'scripts\\run-js-tests.js',
        path.join(REPO_ROOT, 'scripts/run-js-tests.js'),
    ]) {
        assert.deepEqual(parseChangedPaths(runner + '\r\n.\\test\\cli.test.js'), ['scripts/run-js-tests.js', module])
    }
})

test('parseChangedPaths requires string or undefined and rejects Symbol, null-prototype, array, and NUL-byte inputs', async () => {
    const { parseChangedPaths } = await import(RUNNER_URL)
    assert.equal(parseChangedPaths(undefined), null)
    assert.deepEqual(parseChangedPaths('  scripts/run-js-tests.js \n\n test/cli.test.js '), [
        'scripts/run-js-tests.js',
        'test/cli.test.js',
    ])
    assert.deepEqual(parseChangedPaths('   \n  '), [])
    assert.throws(() => parseChangedPaths(null), TypeError)
    assert.throws(() => parseChangedPaths(123), TypeError)
    assert.throws(() => parseChangedPaths(['a.js']), TypeError)
    assert.throws(() => parseChangedPaths(Symbol('paths')), {
        name: 'TypeError',
        message: /parseChangedPaths requires a string or undefined/,
    })
    assert.throws(() => parseChangedPaths(Object.create(null)), {
        name: 'TypeError',
        message: /parseChangedPaths requires a string or undefined/,
    })
    assert.throws(() => parseChangedPaths('scripts/run-js-tests.js\0bad'), TypeError)
})

test('shardSpec rejects array env, ignores inherited Object.prototype keys, and formats non-string values safely', async () => {
    const { shardSpec } = await import(RUNNER_URL)
    assert.throws(() => shardSpec([]), TypeError)

    const nullProtoEnv = Object.create(null)
    nullProtoEnv.NM_SHARD_COUNT = '3'
    nullProtoEnv.NM_SHARD_INDEX = '1'
    assert.deepEqual(shardSpec(nullProtoEnv), { count: 3, index: 1 })

    Object.defineProperty(Object.prototype, 'NM_SHARD_COUNT', {
        value: '4',
        configurable: true,
        writable: true,
    })
    Object.defineProperty(Object.prototype, 'NM_SHARD_INDEX', {
        value: '1',
        configurable: true,
        writable: true,
    })
    try {
        assert.equal(shardSpec({}), null)
        assert.throws(() => shardSpec({ NM_SHARD_COUNT: '2' }), RangeError)
        assert.throws(() => shardSpec({ NM_SHARD_INDEX: '0' }), RangeError)
    } finally {
        delete Object.prototype.NM_SHARD_COUNT
        delete Object.prototype.NM_SHARD_INDEX
    }

    assert.throws(() => shardSpec({ NM_SHARD_COUNT: Symbol('2'), NM_SHARD_INDEX: '0' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '2', NM_SHARD_INDEX: Object.create(null) }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: { toString: () => '2' }, NM_SHARD_INDEX: '0' }), RangeError)
    assert.throws(() => shardSpec({ NM_SHARD_COUNT: '2\0', NM_SHARD_INDEX: '0' }), RangeError)
})

test('isDirectEntry returns false for non-string and NUL-byte argv1 values and true for the runner script', async () => {
    const { isDirectEntry } = await import(RUNNER_URL)
    assert.equal(isDirectEntry(path.join(REPO_ROOT, 'scripts/run-js-tests.js')), true)
    assert.equal(isDirectEntry(''), false)
    assert.equal(isDirectEntry(null), false)
    assert.equal(isDirectEntry(undefined), false)
    assert.equal(isDirectEntry(123), false)
    assert.equal(isDirectEntry({}), false)
    assert.equal(isDirectEntry(Symbol('argv1')), false)
    assert.equal(isDirectEntry(Object.create(null)), false)
    assert.equal(isDirectEntry(`${path.join(REPO_ROOT, 'scripts/run-js-tests.js')}\0`), false)
})
