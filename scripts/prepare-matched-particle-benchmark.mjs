import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const baselineRevision = '5a0a12ef1ffb7f44cff0fcfd8aba06c205d70bc5'
const corpusHash = '957223c33dca0e4709edfa186b504640c1cb613f6524d0a613cc3b24bfed91a9'
const toolHashes = {
    'bench.mjs': '68eb4e41cd5e0ab745f8608aa0f62e4ecfef26d8606c34eba59a55688b557183',
    'page.js': '0ec24f11a86ed50033962b8b0bd5ca091a68eaf9d13fc16ad73e5441a04adb27',
    'loadrule.py': '650f48744bc5fc6f2ffcd5acabc244cb33e84dbecdd4736344148f8e160eb049',
    'sxs.mjs': 'aadf3eb45d3d0322ad1880b19b5ecf2ae646b7ddd34e4a41c771cdfd701c53c5',
    'sxs.py': '534df64a7b9ac545e74e4b346da91f74bfefd3f15f405c0030bfed6a94ea8c76',
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

function isPlainRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function ownProp(obj, key) {
    return isPlainRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function replaceOnce(source, anchor, replacement) {
    if (typeof source !== 'string') {
        throw new TypeError('replaceOnce requires a string source')
    }
    if (typeof anchor !== 'string' || !anchor.length) {
        throw new TypeError('replaceOnce requires a non-empty string anchor')
    }
    if (typeof replacement !== 'string') {
        throw new TypeError('replaceOnce requires a string replacement')
    }
    const position = source.indexOf(anchor)
    assert.ok(position !== -1 && position === source.lastIndexOf(anchor), `Expected a unique benchmark anchor: ${anchor}`)
    return source.slice(0, position) + replacement + source.slice(position + anchor.length)
}

function buildMatchedBench(source) {
    const pageRoute = "    else if (path === '/__bench/page.js') file = join(toolDir, 'page.js')"
    const withHelper = replaceOnce(source, pageRoute,
        `${pageRoute}\n    else if (path === '/__bench/matched-particle-workload.js') file = join(toolDir, 'matched-particle-workload.js')`)
    return replaceOnce(withHelper, 'syncedFrames: 60 }, 180_000)',
        `syncedFrames: 60, particleWorkload: { stateSize: program.matchedParticleStateSize, apply: revision === '${baselineRevision}' } }, 180_000)`)
}

function buildMatchedPage(source) {
    let page = `import { installMatchedParticleWorkload, readMatchedParticleCount } from './matched-particle-workload.js'\n${source}`
    page = replaceOnce(page, 'warmup, frames, syncedFrames }) => {', 'warmup, frames, syncedFrames, particleWorkload }) => {')
    page = replaceOnce(page, '  marks.effectsLoaded = performance.now()',
        '  if (particleWorkload.apply) installMatchedParticleWorkload(renderer, particleWorkload.stateSize)\n  marks.effectsLoaded = performance.now()')
    page = replaceOnce(page, '  marks.firstFrame = performance.now()',
        '  marks.firstFrame = performance.now()\n  const matchedParticleCount = readMatchedParticleCount(renderer.pipeline, particleWorkload.stateSize)')
    page = replaceOnce(page, '  let editMs = null', '  let editMs = null\n  let editedParticleCount = null')
    page = replaceOnce(page, '    editMs = performance.now() - begin',
        '    editMs = performance.now() - begin\n    editedParticleCount = readMatchedParticleCount(renderer.pipeline, particleWorkload.stateSize)')
    return replaceOnce(page, '    editMs,', '    editMs,\n    matchedParticleCount,\n    editedParticleCount,')
}

function buildMatchedDriver(source) {
    // The original driver retains the full corpus and soak. This copy measures the matched inputs.
    const soakStart = source.indexOf('  if (process.exitCode !== 3) {\n    for (const engine')
    const cleanup = source.indexOf('\n} finally {', soakStart)
    assert.ok(soakStart >= 0 && cleanup > soakStart, 'Expected the original side-by-side soak and cleanup')
    return source.slice(0, soakStart) + "  if (process.exitCode !== 3) log({ kind: 'end' })" + source.slice(cleanup)
}

export function parseBenchmarkArgs(argv = process.argv.slice(2)) {
    if (!Array.isArray(argv)) {
        throw new TypeError('parseBenchmarkArgs requires an argument array')
    }
    for (let i = 0; i < argv.length; i++) {
        if (!Object.hasOwn(argv, i) || typeof argv[i] !== 'string') {
            throw new TypeError('parseBenchmarkArgs arguments must be strings')
        }
    }
    if (argv.length < 2) {
        throw new Error('Usage: node scripts/prepare-matched-particle-benchmark.mjs <d03-config> <new-run-directory>')
    }
    if (argv.length > 2) {
        throw new Error(`Unexpected extra argument: ${argv[2]}`)
    }
    const [configPath, outputPath] = argv
    if (!configPath.trim() || configPath.startsWith('-')) {
        throw new Error('Usage: configPath must be a non-empty path')
    }
    if (!outputPath.trim() || outputPath.startsWith('-')) {
        throw new Error('Usage: outputPath must be a non-empty path')
    }
    if (configPath.includes('\0') || outputPath.includes('\0')) {
        throw new Error('Benchmark CLI paths must not contain NUL bytes')
    }
    return { configPath, outputPath }
}

function assertRegularFile(targetPath, label) {
    let stat
    try {
        stat = statSync(targetPath)
    } catch {
        throw new Error(`Benchmark ${label} must be an existing regular file: ${targetPath}`)
    }
    if (typeof stat?.isFile === 'function' && !stat.isFile()) {
        throw new Error(`Benchmark ${label} must be a regular file: ${targetPath}`)
    }
}

function assertDirectory(targetPath, label) {
    let stat
    try {
        stat = statSync(targetPath)
    } catch {
        throw new Error(`Benchmark ${label} must be an existing directory: ${targetPath}`)
    }
    if (typeof stat?.isDirectory === 'function' && !stat.isDirectory()) {
        throw new Error(`Benchmark ${label} must be a directory: ${targetPath}`)
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return resolve(argv1) === resolve(fileURLToPath(import.meta.url))
    }
}

export function runPrepareMatchedParticleBenchmark(argv = process.argv.slice(2)) {
    const { configPath, outputPath } = parseBenchmarkArgs(argv)
    assertRegularFile(configPath, 'config')
    const config = JSON.parse(readFileSync(configPath, 'utf8'))
    assert.ok(isPlainRecord(config), 'Benchmark config must be a JSON object')
    const revisions = ownProp(config, 'revisions')
    assert.equal(isPlainRecord(revisions) ? ownProp(revisions, 'A') : undefined, baselineRevision, 'Expected the pinned particle baseline')
    const programsPath = ownProp(config, 'programs')
    assert.ok(
        typeof programsPath === 'string' && programsPath.trim() && !programsPath.includes('\0'),
        'Benchmark config programs must be a non-empty string without NUL bytes',
    )
    const toolDir = ownProp(config, 'tool')
    assert.ok(
        typeof toolDir === 'string' && toolDir.trim() && !toolDir.includes('\0'),
        'Benchmark config tool must be a non-empty string without NUL bytes',
    )
    assertRegularFile(programsPath, 'programs')
    assertDirectory(toolDir, 'tool')
    const corpus = readFileSync(programsPath)
    assert.equal(sha256(corpus), corpusHash, 'Expected the pinned curated corpus')
    const parsedCorpus = JSON.parse(corpus)
    const originalPrograms = isPlainRecord(parsedCorpus) ? ownProp(parsedCorpus, 'programs') : null
    assert.ok(isPlainRecord(originalPrograms), 'Benchmark corpus must contain a programs object')
    const fixture = new URL('../shaders/tests/fixtures/w25/matched-particle-programs.json', import.meta.url)
    const parsedFixture = JSON.parse(readFileSync(fixture, 'utf8'))
    const fixturePrograms = isPlainRecord(parsedFixture) ? ownProp(parsedFixture, 'programs') : null
    assert.ok(isPlainRecord(fixturePrograms), 'Matched particle fixture must contain a programs object')
    const copies = Object.fromEntries(Object.entries(fixturePrograms).map(([id, spec]) => {
        assert.ok(isPlainRecord(spec), `Expected a fixture object for ${id}`)
        const dslSha256 = ownProp(spec, 'dslSha256')
        const matchedParticleStateSize = ownProp(spec, 'matchedParticleStateSize')
        const original = ownProp(originalPrograms, id)
        const rawDsl = ownProp(original, 'dsl')
        assert.equal(typeof rawDsl, 'string', `Expected the original DSL for ${id}`)
        const title = ownProp(original, 'title')
        const author = ownProp(original, 'author')
        const license = ownProp(original, 'license')
        const dsl = rawDsl.replaceAll('\r\n', '\n')
        assert.equal(sha256(dsl), dslSha256, `Unexpected DSL hash for ${id}`)
        const sizes = Array.from(dsl.matchAll(/\.pointsEmit\(stateSize:\s*x(\d+)\)/g), ([, size]) => Number(size))
        assert.deepEqual(sizes, [matchedParticleStateSize], `Unexpected authored particle size for ${id}`)
        return [id, { title, author, license, dslSha256, matchedParticleStateSize, dsl }]
    }))

    const tools = Object.fromEntries(Object.entries(toolHashes).map(([file, hash]) => {
        const toolPath = join(toolDir, file)
        assertRegularFile(toolPath, `tool ${file}`)
        const source = readFileSync(toolPath, 'utf8')
        assert.equal(sha256(source), hash, `Expected the pinned benchmark source for ${file}`)
        return [file, source]
    }))
    tools['bench.mjs'] = buildMatchedBench(tools['bench.mjs'])
    tools['page.js'] = buildMatchedPage(tools['page.js'])
    tools['sxs.mjs'] = buildMatchedDriver(tools['sxs.mjs'])
    tools['matched-particle-workload.js'] = readFileSync(new URL('../shaders/tests/matched-particle-workload.js', import.meta.url))

    const dir = resolve(outputPath)
    const tool = join(dir, 'tool')
    const programs = join(dir, 'programs.json')
    mkdirSync(dir, { mode: 0o700 })
    mkdirSync(tool, { mode: 0o700 })
    for (const [file, source] of Object.entries(tools)) writeFileSync(join(tool, file), source)
    writeFileSync(programs, `${JSON.stringify({ programs: copies }, null, 2)}\n`)
    const matched = {
        ...config,
        tool,
        programs,
        out: join(dir, 'results'),
        only: Object.keys(copies),
        toolSha256: Object.fromEntries(Object.entries(tools).map(([file, source]) => [file, sha256(source)])),
    }
    writeFileSync(join(dir, 'config.json'), `${JSON.stringify(matched, null, 2)}\n`, { mode: 0o600 })
}

if (isDirectEntry()) {
    runPrepareMatchedParticleBenchmark()
}
