import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
    caseVariants,
    compareCatalog,
    extractTarArchive,
    isolatedGitEnv,
    metadataSnapshot,
    parseArgs,
    perfBudget,
    pinPath,
    pinTargets,
    providerCases,
    providerPinPath,
    runsTarget,
    readPackageDir,
    realmSourceFile,
} from '../../scripts/audit-portable-migration.mjs'

test('audit-portable-migration.mjs validates perfBudget, pinPath, providerPinPath, caseVariants, readPackageDir, isolatedGitEnv, and duplicate CLI flags', () => {
    assert.throws(() => perfBudget([]), RangeError)
    assert.throws(() => perfBudget([NaN]), RangeError)
    assert.throws(() => perfBudget([-1]), RangeError)
    assert.throws(() => perfBudget('bad'), TypeError)

    assert.throws(() => pinPath('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    assert.throws(() => pinPath('/tmp/repo', '../escape'), /Invalid effect ID/i)
    assert.throws(() => providerPinPath('/tmp/repo\0bad', 'synth/noise'), /without NUL bytes/i)
    assert.throws(() => providerPinPath('/tmp/repo', '../escape'), /Invalid effect ID/i)

    assert.throws(() => caseVariants('synth/noise', null), TypeError)
    assert.throws(() => caseVariants('synth/noise', []), TypeError)
    assert.throws(() => readPackageDir('/tmp/pkg\0bad'), /without NUL bytes/i)
    assert.throws(() => isolatedGitEnv('/tmp/home\0bad'), /without NUL bytes/i)

    assert.throws(() => parseArgs(['--check', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--record', '--reference', '1.5.0']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--pins', '--pins', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--perf', '--perf', '--check']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--pins', '--check', '--providers', '--providers']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--consumers', '--consumers']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--record', '--reference', '1.5.0', '--replace-baseline', '--replace-baseline']), /duplicate|once/i)
    assert.throws(() => parseArgs(['--perf', '--record', '--replace-budgets', '--replace-budgets']), /duplicate|once/i)
})

function withPrototypeProps(proto, entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(proto, key))
        Object.defineProperty(proto, key, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        })
    }
    try {
        return fn()
    } finally {
        for (const [key, desc] of previous) {
            if (desc === undefined) delete proto[key]
            else Object.defineProperty(proto, key, desc)
        }
    }
}

function buildTarRecord(name, payload, typeFlag = '0') {
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8')
    const header = Buffer.alloc(512, 0)
    header.write(name, 0, Math.min(Buffer.byteLength(name), 100), 'utf8')
    header.write('0000644\0', 100, 8, 'ascii')
    header.write('0000000\0', 108, 8, 'ascii')
    header.write('0000000\0', 116, 8, 'ascii')
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii')
    header.write('00000000000\0', 136, 12, 'ascii')
    header.fill(0x20, 148, 156)
    header.write(typeFlag, 156, 1, 'ascii')
    header.write('ustar\0', 257, 6, 'ascii')
    header.write('00', 263, 2, 'ascii')
    let sum = 0
    for (let i = 0; i < 512; i++) sum += header[i]
    header.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii')
    const pad = (512 - (data.length % 512)) % 512
    return Buffer.concat([header, data, Buffer.alloc(pad, 0)])
}

function makePaxLine(key, value) {
    const body = ` ${key}=${value}\n`
    let total = Buffer.byteLength(body) + 1
    while (String(total).length + Buffer.byteLength(body) !== total) {
        total = String(total).length + Buffer.byteLength(body)
    }
    return `${total}${body}`
}

test('audit-portable-migration.mjs guards metadataSnapshot own fields, sparse passes, and non-object state/uniforms', () => {
    const fakeEngine = {
        Effect: class FakeEffect {},
        isStarterEffect: () => true,
        hasTexSurfaceParam: () => false,
        hasExplicitTexParam: () => false,
        needsInputTex3d: () => false,
        is3dGenerator: () => false,
        is3dProcessor: () => false,
        getVolGeoParams: () => ({ volParam: null, geoParam: null }),
        definitionSchema: () => ({}),
    }

    withPrototypeProps(Object.prototype, {
        starter: true,
        name: 'forgedName',
        program: 'forgedProgram',
        type: 'forgedType',
    }, () => {
        const snap = metadataSnapshot({
            id: 'synth/demo',
            effect: {
                instance: {
                    namespace: 'synth',
                    func: 'demo',
                    passes: [null, { program: 'main' }, { name: 'p2' }],
                    state: 'abc',
                    uniforms: 'xyz',
                },
            },
            manifestEntry: {},
            files: [],
            engine: fakeEngine,
        })
        assert.equal(snap.starter.manifest, false)
        assert.deepEqual(snap.passOrder, [
            [null, null, null],
            [null, 'main', null],
            ['p2', null, null],
        ])
        assert.deepEqual(snap.ephemeral, { state: [], uniforms: [] })
    })

    withPrototypeProps(Array.prototype, {
        0: { name: 'hole', program: 'hole', type: 'hole' },
    }, () => {
        const sparsePasses = new Array(2)
        sparsePasses[1] = { name: 'render', program: 'main', type: 'render' }
        const snap = metadataSnapshot({
            id: 'synth/demo',
            effect: {
                instance: {
                    namespace: 'synth',
                    func: 'demo',
                    passes: sparsePasses,
                    state: { ok: 1 },
                    uniforms: { u: 2 },
                },
            },
            manifestEntry: { starter: true },
            files: [],
            engine: fakeEngine,
        })
        assert.equal(snap.starter.manifest, true)
        assert.deepEqual(snap.passOrder, [['render', 'main', 'render']])
        assert.deepEqual(snap.ephemeral, { state: ['ok'], uniforms: ['u'] })
    })
})

test('audit-portable-migration.mjs keeps PAX entry headers null-prototype in extractTarArchive', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-audit-pax-proto-'))
    try {
        const tar = Buffer.concat([
            buildTarRecord('PaxHeader', makePaxLine('mtime', '1700000000'), 'x'),
            buildTarRecord('real.txt', 'hello'),
            Buffer.alloc(1024, 0),
        ])
        withPrototypeProps(Object.prototype, { path: 'forged.txt', size: 'junk' }, () => {
            const outDir = path.join(tmp, 'out')
            extractTarArchive(tar, outDir)
            assert.equal(fs.readFileSync(path.join(outDir, 'real.txt'), 'utf8'), 'hello')
            assert.equal(fs.existsSync(path.join(outDir, 'forged.txt')), false)
        })
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }
})

test('realm source lookups require a canonical file in a served directory', t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'realm-source-')))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const file = path.join(root, 'shaders', 'test.js')
    fs.mkdirSync(path.dirname(file))
    fs.writeFileSync(file, '')
    assert.equal(realmSourceFile(root, 'shaders/test.js'), file)
    for (const invalid of ['shaders/%', 'shaders', 'elsewhere/test.js']) {
        assert.equal(realmSourceFile(root, invalid), null)
    }
    const resolve = fs.realpathSync
    t.mock.method(fs, 'realpathSync', target => target === file ? path.join(root, 'elsewhere.js') : resolve(target))
    assert.equal(realmSourceFile(root, 'shaders/test.js'), null)
})

test('extractTarArchive rejects an existing redirected parent before writing', t => {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'archive-parent-')))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    const dir = path.join(root, 'assets')
    fs.mkdirSync(dir)
    const inspect = fs.lstatSync
    t.mock.method(fs, 'lstatSync', (file, ...args) => file === dir
        ? { isSymbolicLink: () => true }
        : inspect(file, ...args))
    assert.throws(() => extractTarArchive(buildTarRecord('assets/file.js', 'content'), root), /symbolic link/)
    assert.equal(fs.existsSync(path.join(dir, 'file.js')), false)
})

test('compiler preparation belongs to the repository being checked', async t => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'compiler-roots-'))
    t.after(() => fs.rmSync(root, { recursive: true, force: true }))
    for (const name of ['first', 'second']) {
        const repo = path.join(root, name)
        for (const dir of ['effects', 'src/lang', 'src/renderer']) {
            fs.mkdirSync(path.join(repo, 'shaders', dir), { recursive: true })
        }
        const write = (file, source) => fs.writeFileSync(path.join(repo, 'shaders', file), source)
        write('effects/manifest.json', '{}')
        write('src/lang/enums.js', 'export function mergeIntoEnums() {}')
        write('src/lang/std_enums.js', 'export const stdEnums = {}')
        write('src/renderer/canvas.js', 'export function isStarterEffect() {}')
        write('src/index.js', `
            export class CanvasRenderer {}
            export function registerStarterOps() {}
            export const compile = () => ({ plans: [{ chain: [{ op: 'filter.${name}' }] }] })
        `)
        assert.equal(await runsTarget(repo, 'filter/' + name, ''), true)
    }
})

test('provider cases reject folder names without a namespace separator', t => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-folders-'))
    t.after(() => fs.rmSync(repo, { recursive: true, force: true }))
    const root = path.join(repo, 'shaders/tests/fixtures/portable')
    fs.mkdirSync(path.join(root, 'providers/blur'), { recursive: true })
    fs.writeFileSync(path.join(root, 'render-cases.json'), '{"cases":{}}')
    assert.throws(() => providerCases(repo), /invalid provider.*blur/i)
})

test('compareCatalog rejects absent or empty snapshots for listed effects', () => {
    const id = 'synth/noise'
    const metadata = { [id]: { id } }
    const exportKinds = [[id, 'instance']]
    const baseline = { effectIds: [id], referenceEffectIds: [id], metadata, exportKinds }
    const observed = { treeIds: [id], manifestIds: [id], metadata, exportKinds }
    const context = { closed: true, commitOn: () => ({ published: true }) }
    assert.deepEqual(compareCatalog(baseline, observed, context), [])
    for (const missing of [null, {}, { [id]: null }, { [id]: {} }]) {
        for (const [before, after] of [[missing, metadata], [metadata, missing], [missing, missing]]) {
            const problems = compareCatalog({ ...baseline, metadata: before }, { ...observed, metadata: after }, context)
            assert.ok(problems.some(problem => problem.includes(id) && problem.includes('metadata')))
        }
    }
})

test('audit-portable-migration.mjs validates compareCatalog awaiting, readPackageDir shapes/fs entries, pinTargets, caseVariants, perfBudget, and parseArgs', () => {
    const minimalBaseline = {
        sourceSha: 'a'.repeat(40),
        effectIds: ['synth/noise'],
        referenceEffectIds: ['synth/noise'],
        exportKinds: [['synth/noise', 'instance']],
        metadata: { 'synth/noise': { id: 'synth/noise', v: 1 } },
    }
    const minimalObserved = {
        treeIds: ['synth/noise'],
        manifestIds: ['synth/noise'],
        exportKinds: [['synth/noise', 'instance']],
        metadata: { 'synth/noise': { id: 'synth/noise', v: 2 } },
    }
    const baseCtx = {
        mergeBaseIds: ['synth/noise'],
        commitOn: () => ({ main: true, published: true, line: true }),
    }
    assert.throws(
        () => compareCatalog(minimalBaseline, minimalObserved, { ...baseCtx, awaiting: 'synth/noise' }),
        TypeError,
    )
    withPrototypeProps(Array.prototype, { 0: 'synth/noise' }, () => {
        const sparseAwaiting = new Array(1)
        assert.throws(
            () => compareCatalog(minimalBaseline, minimalObserved, { ...baseCtx, awaiting: sparseAwaiting }),
            TypeError,
        )
    })

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-audit-pkg-dir-'))
    const defJsonName = ['definition', 'json'].join('.')
    try {
        const nullDefDir = path.join(tmp, 'null-def')
        fs.mkdirSync(nullDefDir, { recursive: true })
        fs.writeFileSync(path.join(nullDefDir, defJsonName), 'null\n')
        assert.throws(() => readPackageDir(nullDefDir), /must be a JSON object/)

        const arrDefDir = path.join(tmp, 'arr-def')
        fs.mkdirSync(arrDefDir, { recursive: true })
        fs.writeFileSync(path.join(arrDefDir, defJsonName), '[]\n')
        assert.throws(() => readPackageDir(arrDefDir), /must be a JSON object/)

        const fileLangDir = path.join(tmp, 'file-lang')
        fs.mkdirSync(path.join(fileLangDir, 'wgsl', 'dirEntry.wgsl'), { recursive: true })
        fs.writeFileSync(path.join(fileLangDir, defJsonName), JSON.stringify({ name: 'Demo', func: 'demo' }))
        fs.writeFileSync(path.join(fileLangDir, 'glsl'), 'not a directory')
        fs.writeFileSync(path.join(fileLangDir, 'wgsl', '__proto__.wgsl'), '@fragment fn main() {}')
        const pkg = readPackageDir(fileLangDir)
        assert.equal(Object.hasOwn(pkg.shaders, 'dirEntry'), false)
        assert.equal(Object.hasOwn(pkg.shaders, '__proto__'), true)
        assert.equal(Object.getPrototypeOf(pkg.shaders), Object.prototype)
        assert.equal(pkg.shaders.__proto__.wgsl, '@fragment fn main() {}')
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true })
    }

    const arrOpts = []
    arrOpts.baselineIds = []
    arrOpts.cases = {}
    assert.throws(() => pinTargets(null), /plain options object/)
    assert.throws(() => pinTargets(arrOpts), /plain options object/)
    assert.throws(() => pinTargets({ baselineIds: [], cases: [] }), /plain cases object/)
    assert.throws(() => pinTargets({ baselineIds: [], cases: {}, listed: 'synth/noise' }), /listed must be a dense array/)
    withPrototypeProps(Array.prototype, { 0: 'synth/noise' }, () => {
        assert.throws(() => pinTargets({ baselineIds: [], cases: {}, listed: new Array(1) }), /listed must be a dense array/)
        assert.throws(() => pinTargets({ baselineIds: new Array(1), cases: {} }), /dense baselineIds array/)
    })

    const sparseFrames = new Array(3)
    sparseFrames[0] = 0
    sparseFrames[2] = 2
    const sparseFramesRes = caseVariants('synth/demo', {
        withoutTarget: null,
        timeline: { frames: sparseFrames },
    })
    assert.match(sparseFramesRes.problem, /at least three frames/)

    withPrototypeProps(Array.prototype, { 0: { afterFrame: 99 } }, () => {
        const sparseTextures = new Array(1)
        const sparseMidi = new Array(1)
        const sparseMidiInputs = new Array(1)
        const texRes = caseVariants('synth/demo', {
            withoutTarget: null,
            timeline: { frames: [0, 1, 2] },
            textureInputs: sparseTextures,
        })
        assert.equal(texRes.problem, undefined)
        assert.ok(texRes.variants.firstFrames)

        const midiRes = caseVariants('synth/demo', {
            withoutTarget: null,
            timeline: { frames: [0, 1, 2] },
            midiMessages: sparseMidi,
        })
        assert.equal(midiRes.problem, undefined)
        assert.equal(midiRes.variants.withoutInputs, undefined)
        assert.ok(midiRes.variants.firstFrames)

        const midiInRes = caseVariants('synth/demo', {
            withoutTarget: null,
            midiInputs: sparseMidiInputs,
        })
        assert.equal(midiInRes.problem, undefined)
        assert.equal(midiInRes.variants.withoutInputs, undefined)
    })

    withPrototypeProps(Array.prototype, { 0: 1 }, () => {
        const sparseMedians = new Array(2)
        sparseMedians[1] = 2
        assert.throws(() => perfBudget(sparseMedians), TypeError)
    })

    withPrototypeProps(Array.prototype, { 0: '--check' }, () => {
        const sparseArgv = new Array(1)
        assert.throws(() => parseArgs(sparseArgv), TypeError)
    })
    assert.throws(() => parseArgs(['--record', '--reference', '1.5.0\0bad']), /NUL/)
    assert.throws(() => parseArgs(['--record', '--effects', 'synth/noise\0bad', '--commit', 'a'.repeat(40)]), /NUL/)
    assert.throws(() => parseArgs(['--realms', '--versions', '1.5.0\0bad']), /NUL/)
})

test('isolatedGitEnv disables background auto-gc in its isolated gitconfig', t => {
    const home = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'isolated-git-gc-'))
    t.after(() => fs.rmSync(home, { recursive: true, force: true }))
    const savedGitDir = process.env.GIT_DIR
    try {
        process.env.GIT_DIR = path.join(home, 'elsewhere.git')
        const env = isolatedGitEnv(home)
        assert.equal(env.GIT_DIR, undefined)
        assert.equal(env.GIT_CONFIG_NOSYSTEM, '1')
        assert.equal(env.HOME, home)
        assert.equal(env.XDG_CONFIG_HOME, home)
        assert.equal(env.GIT_CONFIG_GLOBAL, path.join(home, 'gitconfig'))
        assert.equal(
            fs.readFileSync(env.GIT_CONFIG_GLOBAL, 'utf8'),
            '[gc]\n\tauto = 0\n\tautoDetach = false\n',
        )
        assert.throws(() => isolatedGitEnv(home), /needs an empty directory/)

        const repo = path.join(home, 'repo')
        execFileSync('git', ['init', '-q', '--initial-branch=2.x', '--template=', repo], { env })
        assert.equal(execFileSync('git', ['config', '--get', 'gc.auto'], { cwd: repo, env, encoding: 'utf8' }).trim(), '0')
        assert.equal(execFileSync('git', ['config', '--get', 'gc.autoDetach'], { cwd: repo, env, encoding: 'utf8' }).trim(), 'false')
    } finally {
        if (savedGitDir === undefined) delete process.env.GIT_DIR
        else process.env.GIT_DIR = savedGitDir
    }
})
