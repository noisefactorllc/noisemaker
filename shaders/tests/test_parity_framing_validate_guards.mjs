import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import * as framingCorpus from '../scripts/framing-corpus.mjs'
import {
    DEFAULT_PACKAGE,
    parseValidatePortableArgs,
    validatePortable,
} from '../../scripts/validate-portable.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(__dirname, '..', '..')
const VERIFY_SCRIPT = path.join(REPO_ROOT, 'scripts/verify-shader-parity-attestations.mjs')

test('verify-shader-parity-attestations guards direct entry and rejects missing --files values, empty entries, and unknown flags', async () => {
    const importCheck = spawnSync(
        process.execPath,
        ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(VERIFY_SCRIPT).href)}); console.log('IMPORTED:' + typeof m.parseVerifierArgs)`],
        { cwd: REPO_ROOT, encoding: 'utf8', timeout: 15000 },
    )
    assert.equal(importCheck.status, 0, importCheck.stderr)
    assert.match(importCheck.stdout, /IMPORTED:function/, `import must not exit early; stdout=${importCheck.stdout}`)

    const mod = await import('../../scripts/verify-shader-parity-attestations.mjs')
    assert.equal(typeof mod.parseVerifierArgs, 'function')

    assert.deepEqual(mod.parseVerifierArgs([]), { help: false, files: null })
    assert.deepEqual(mod.parseVerifierArgs(['--help']), { help: true, files: null })
    assert.deepEqual(mod.parseVerifierArgs(['-h']), { help: true, files: null })
    assert.deepEqual(
        mod.parseVerifierArgs(['--files', 'a.wgsl, b.wgsl']),
        { help: false, files: ['a.wgsl', 'b.wgsl'] },
    )
    assert.deepEqual(
        mod.parseVerifierArgs(['--files=a.wgsl,b.wgsl']),
        { help: false, files: ['a.wgsl', 'b.wgsl'] },
    )

    assert.throws(() => mod.parseVerifierArgs(null), TypeError)
    assert.throws(() => mod.parseVerifierArgs('--files'), TypeError)
    assert.throws(() => mod.parseVerifierArgs([123]), TypeError)
    assert.throws(() => mod.parseVerifierArgs(['--help', 123]), TypeError)
    assert.throws(() => mod.parseVerifierArgs(['--files', 123]), TypeError)

    assert.throws(() => mod.parseVerifierArgs(['--bogus']), /Unknown|--bogus/i)
    assert.throws(() => mod.parseVerifierArgs(['extra.wgsl']), /Unknown|Unexpected/i)
    assert.throws(() => mod.parseVerifierArgs(['--files']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '--other']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '-x']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', '   ']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files=']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', 'a.wgsl,,b.wgsl']), /--files/)
    assert.throws(() => mod.parseVerifierArgs(['--files', 'a.wgsl', '--files', 'b.wgsl']), /Duplicate|--files/i)

    const cliHelp = spawnSync(process.execPath, [VERIFY_SCRIPT, '--help'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliHelp.status, 0, cliHelp.stderr)
    assert.match(cliHelp.stdout, /Usage:/i)

    const cliMissingVal = spawnSync(process.execPath, [VERIFY_SCRIPT, '--files'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliMissingVal.status, 2)
    assert.match(cliMissingVal.stderr, /--files/)

    const cliUnknown = spawnSync(process.execPath, [VERIFY_SCRIPT, '--bogus'], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        timeout: 15000,
    })
    assert.equal(cliUnknown.status, 2)
    assert.match(cliUnknown.stderr, /Unknown|--bogus/i)
})

test('framing-corpus rejects non-string, single-dash, and blank CLI args and malformed checkFixture fields', () => {
    assert.throws(() => framingCorpus.parseCliArgs([123]), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['--help', 123]), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', 123, '--noisedeck', '/nd']), TypeError)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', '-x', '--noisedeck', '/nd']), /--ports/)
    assert.throws(() => framingCorpus.parseCliArgs(['cases', '--ports', '   ', '--noisedeck', '/nd']), /--ports/)
    assert.throws(() => framingCorpus.parseCliArgs(['verify', '--ports', '/p', '--noisedeck', '   ']), /--noisedeck/)

    const dsl = 'search synth, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)\n'
    const digest = framingCorpus.sha256(dsl)

    const badRenderers = framingCorpus.checkFixture(
        {
            inventory: { ids: { 'src/a': digest } },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: null,
                ids: [{ id: 'src/a' }],
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(badRenderers.some((p) => /renderers/i.test(p)), `expected renderers problem, got: ${badRenderers.join('; ')}`)

    const badIds = framingCorpus.checkFixture(
        {
            inventory: { ids: { 'src/a': digest } },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: ['pointsRender'],
                ids: [null, { id: '' }, 42],
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(badIds.some((p) => /invalid ID|no ID/i.test(p)), `expected invalid ID problem, got: ${badIds.join('; ')}`)

    const nonArrayIds = framingCorpus.checkFixture(
        {
            inventory: { ids: [digest] },
            cases: [{
                file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                sha256: digest,
                renderers: ['pointsRender'],
                ids: { id: '0' },
            }],
        },
        () => dsl,
        () => ['a.dsl'],
    )
    assert.ok(nonArrayIds.some((p) => /ID/i.test(p)), `expected non-array ids problem, got: ${nonArrayIds.join('; ')}`)

    assert.throws(
        () => framingCorpus.checkFixture({ inventory: { ids: {} }, cases: [] }, () => null, () => null),
        TypeError,
    )
})

test('framing-corpus parseCliArgs rejects sparse argv and ignores inherited required flags', () => {
    const sparse = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: '--help', configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.parseCliArgs(sparse), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    Object.defineProperty(Object.prototype, '--ports', { value: '/evil/ports', configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.parseCliArgs(['cases', '--noisedeck', '/nd']), /--ports/)
    } finally {
        delete Object.prototype['--ports']
    }

    Object.defineProperty(Object.prototype, '--noisedeck', { value: '/evil/nd', configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.parseCliArgs(['verify', '--ports', '/p']), /--noisedeck/)
    } finally {
        delete Object.prototype['--noisedeck']
    }
})

test('framing-corpus renderProblems guards containers, coercion, non-numeric metrics, sparse arrays, and prototype pollution', () => {
    const baseCheck = {
        backends: ['webgl2'],
        resolutions: [[64, 64]],
        coverageIntersectionOverUnion: 0.98,
    }
    const baseCases = [
        {
            ids: [{ id: 'case/a' }],
            exempt: [],
            coverage: [{ renderer: 'pointsRender', line: 1, mode: 'perspective' }],
        },
    ]
    const passing = new Map([
        ['case/a', { 'webgl2:64x64': [{ renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1 }] }],
    ])

    // Container / config validation
    assert.throws(() => framingCorpus.renderProblems(null, passing, baseCheck), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, {}, baseCheck), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, null), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, []), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, { ...baseCheck, backends: [''] }), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, { ...baseCheck, resolutions: [[0, 64]] }), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, { ...baseCheck, coverageIntersectionOverUnion: '0.98' }), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, { ...baseCheck, coverageIntersectionOverUnion: Number.NaN }), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, baseCheck, 'case/a'), TypeError)
    assert.throws(() => framingCorpus.renderProblems(baseCases, passing, baseCheck, 42), TypeError)

    const sparseCases = new Array(1)
    const sparseExpected = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: baseCases[0], configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.renderProblems(sparseCases, passing, baseCheck), TypeError)
    } finally {
        delete Array.prototype[0]
    }
    Object.defineProperty(Array.prototype, 0, { value: 'case/a', configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.renderProblems(baseCases, passing, baseCheck, sparseExpected), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    // Missing / non-numeric / coerced iou and lit counts must never crash or pass
    for (const badStep of [
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100 },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: null },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: '1' },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: true },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: Number.NaN },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: Number.POSITIVE_INFINITY },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1.5 },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: -0.1 },
        { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: Symbol('i'), uni: 100, iou: Symbol('iou') },
        { renderer: 'pointsRender', lit1: '100', lit2: 100, inter: 100, uni: 100, iou: 1 },
        { renderer: 'pointsRender', lit1: true, lit2: 100, inter: 100, uni: 100, iou: 1 },
        { renderer: 'pointsRender', lit1: Number.POSITIVE_INFINITY, lit2: 100, inter: 100, uni: 100, iou: 1 },
        { renderer: 'pointsRender', lit1: Symbol('l1'), lit2: 100, inter: 100, uni: 100, iou: 1 },
        null,
    ]) {
        const res = new Map([['case/a', { 'webgl2:64x64': [badStep] }]])
        const probs = framingCorpus.renderProblems(baseCases, res, baseCheck)
        assert.ok(probs.length > 0, `expected problem for badStep ${String(badStep)}`)
        // Corrupt/missing metrics are structural defects, so expectedFailures must NOT mask them.
        const masked = framingCorpus.renderProblems(baseCases, res, baseCheck, ['case/a'])
        assert.ok(masked.length > 0, `expectedFailures must not mask structural defect for ${String(badStep)}`)
    }

    // Sparse steps array under Array.prototype[0] must fail
    const sparseSteps = new Array(1)
    Object.defineProperty(Array.prototype, 0, {
        value: { renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1 },
        configurable: true,
        writable: true,
    })
    try {
        const res = new Map([['case/a', { 'webgl2:64x64': sparseSteps }]])
        const probs = framingCorpus.renderProblems(baseCases, res, baseCheck)
        assert.ok(probs.length > 0, `expected sparse steps problem, got: ${probs.join('; ')}`)
    } finally {
        delete Array.prototype[0]
    }

    // Object.prototype pollution on caseResult key, step fields, coverage, and exempt
    const rectCheck = { backends: ['webgl2'], resolutions: [[128, 64]], coverageIntersectionOverUnion: 0.98 }
    const orthoCases = [{
        ids: [{ id: 'case/ortho' }],
        coverage: [{ renderer: 'pointsRender', line: 1, mode: 'ortho' }],
    }]
    const lowOrtho = new Map([
        ['case/ortho', { 'webgl2:128x64': [{ renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 10, uni: 100, iou: 0.1 }] }],
    ])
    Object.defineProperty(Object.prototype, 'exempt', { value: [1], configurable: true, writable: true })
    try {
        const probs = framingCorpus.renderProblems(orthoCases, lowOrtho, rectCheck)
        assert.ok(probs.some(p => /IoU 0\.100000/.test(p)), `inherited exempt must not bypass IoU: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype.exempt
    }

    // String exempt ('1'.includes(1) === true) and sparse exempt must not bypass IoU
    const stringExemptCases = [{ ...orthoCases[0], exempt: '1' }]
    assert.ok(framingCorpus.renderProblems(stringExemptCases, lowOrtho, rectCheck).length > 0)
    const sparseExempt = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: 1, configurable: true, writable: true })
    try {
        const sparseExemptCases = [{ ...orthoCases[0], exempt: sparseExempt }]
        assert.ok(framingCorpus.renderProblems(sparseExemptCases, lowOrtho, rectCheck).length > 0)
    } finally {
        delete Array.prototype[0]
    }

    Object.defineProperty(Object.prototype, 'webgl2:64x64', {
        value: [{ renderer: 'pointsRender', lit1: 100, lit2: 100, inter: 100, uni: 100, iou: 1 }],
        configurable: true,
        writable: true,
    })
    try {
        const emptyCaseRes = new Map([['case/a', {}]])
        const probs = framingCorpus.renderProblems(baseCases, emptyCaseRes, baseCheck)
        assert.ok(probs.some(p => /no step results/.test(p)), `inherited key must not pass: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype['webgl2:64x64']
    }

    Object.defineProperty(Object.prototype, 'renderer', { value: 'pointsRender', configurable: true, writable: true })
    Object.defineProperty(Object.prototype, 'lit1', { value: 100, configurable: true, writable: true })
    Object.defineProperty(Object.prototype, 'lit2', { value: 100, configurable: true, writable: true })
    Object.defineProperty(Object.prototype, 'iou', { value: 1, configurable: true, writable: true })
    try {
        const emptyStepRes = new Map([['case/a', { 'webgl2:64x64': [{}] }]])
        const probs = framingCorpus.renderProblems(baseCases, emptyStepRes, baseCheck)
        assert.ok(probs.length > 0, `inherited step metrics must not pass: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype.renderer
        delete Object.prototype.lit1
        delete Object.prototype.lit2
        delete Object.prototype.iou
    }

    // Non-plain caseResult
    assert.ok(framingCorpus.renderProblems(baseCases, new Map([['case/a', 42]]), baseCheck).length > 0)
    assert.ok(framingCorpus.renderProblems(baseCases, new Map([['case/a', []]]), baseCheck).length > 0)
})

test('framing-corpus proofProblems guards containers, coercion, sparse arrays, and prototype pollution', () => {
    const validCases = [{
        ids: [{ id: 'case/p' }],
        proof: [{ renderer: 'pointsRender', line: 1, points: 5 }],
    }]
    assert.throws(() => framingCorpus.proofProblems(null, new Map()), TypeError)
    assert.throws(() => framingCorpus.proofProblems(validCases, {}), TypeError)

    const sparseCases = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: validCases[0], configurable: true, writable: true })
    try {
        assert.throws(() => framingCorpus.proofProblems(sparseCases, new Map([['case/p', 5]])), TypeError)
    } finally {
        delete Array.prototype[0]
    }

    // String coercion bypass: 0 + '5' === '05' previously matched results.get(id) === '05'
    const strPoints = [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: '5' }] }]
    assert.ok(framingCorpus.proofProblems(strPoints, new Map([['case/p', '05']])).length > 0)

    const boolPoints = [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: true }] }]
    assert.ok(framingCorpus.proofProblems(boolPoints, new Map([['case/p', 1]])).length > 0)

    const floatPoints = [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: 1.5 }] }]
    assert.ok(framingCorpus.proofProblems(floatPoints, new Map([['case/p', 1.5]])).length > 0)

    const negPoints = [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: -1, reason: 'neg' }] }]
    assert.ok(framingCorpus.proofProblems(negPoints, new Map([['case/p', -1]])).length > 0)

    // Blank/non-string reason on 0 points
    const blankReason = [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: 0, reason: '   ' }] }]
    assert.ok(framingCorpus.proofProblems(blankReason, new Map([['case/p', 0]])).some(p => /records no reason/.test(p)))

    // Inherited Object.prototype.proof and Object.prototype.reason
    Object.defineProperty(Object.prototype, 'proof', {
        value: [{ renderer: 'pointsRender', line: 1, points: 5 }],
        configurable: true,
        writable: true,
    })
    try {
        const probs = framingCorpus.proofProblems([{ ids: [{ id: 'case/p' }] }], new Map([['case/p', 5]]))
        assert.ok(probs.includes('case/p records no proof plan'), `inherited proof must not pass: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype.proof
    }

    Object.defineProperty(Object.prototype, 'reason', { value: 'inherited reason', configurable: true, writable: true })
    try {
        const probs = framingCorpus.proofProblems(
            [{ ids: [{ id: 'case/p' }], proof: [{ renderer: 'pointsRender', line: 1, points: 0 }] }],
            new Map([['case/p', 0]]),
        )
        assert.ok(probs.some(p => /records no reason/.test(p)), `inherited reason must not pass: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype.reason
    }

    // Sparse entry.proof under Array.prototype[0]
    const sparseProof = new Array(1)
    Object.defineProperty(Array.prototype, 0, {
        value: { renderer: 'pointsRender', line: 1, points: 5 },
        configurable: true,
        writable: true,
    })
    try {
        const probs = framingCorpus.proofProblems([{ ids: [{ id: 'case/p' }], proof: sparseProof }], new Map([['case/p', 5]]))
        assert.ok(probs.length > 0, `sparse proof must fail: ${probs.join('; ')}`)
    } finally {
        delete Array.prototype[0]
    }

    // Symbol result value must not throw during formatting
    assert.ok(framingCorpus.proofProblems(validCases, new Map([['case/p', Symbol('s')]])).length > 0)
})

test('framing-corpus checkFixture guards sparse arrays and inherited fixture/entry properties', () => {
    const dsl = 'search synth, render\nnoise().pointsEmit().pointsRender().write(o0)\nrender(o0)\n'
    const digest = framingCorpus.sha256(dsl)

    Object.defineProperty(Object.prototype, 'inventory', {
        value: { ids: { 'src/a': digest } },
        configurable: true,
        writable: true,
    })
    Object.defineProperty(Object.prototype, 'cases', {
        value: [{ file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl', sha256: digest, renderers: ['pointsRender'], ids: [{ id: 'src/a' }] }],
        configurable: true,
        writable: true,
    })
    try {
        const probs = framingCorpus.checkFixture({}, () => dsl, () => ['a.dsl'])
        assert.ok(probs.some(p => /not listed/.test(p)), `inherited cases must not list a.dsl: ${probs.join('; ')}`)
    } finally {
        delete Object.prototype.inventory
        delete Object.prototype.cases
    }

    const sparseRenderers = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: 'pointsRender', configurable: true, writable: true })
    try {
        const probs = framingCorpus.checkFixture(
            {
                inventory: { ids: { 'src/a': digest } },
                cases: [{
                    file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                    sha256: digest,
                    renderers: sparseRenderers,
                    ids: [{ id: 'src/a' }],
                }],
            },
            () => dsl,
            () => ['a.dsl'],
        )
        assert.ok(probs.some(p => /renderers/i.test(p)), `sparse renderers must fail: ${probs.join('; ')}`)
    } finally {
        delete Array.prototype[0]
    }

    const sparseDir = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: 'a.dsl', configurable: true, writable: true })
    try {
        assert.throws(
            () => framingCorpus.checkFixture({ inventory: { ids: {} }, cases: [] }, () => null, () => sparseDir),
            TypeError,
        )
    } finally {
        delete Array.prototype[0]
    }

    // Sparse cases, sparse ids, and Symbol sha256 must report problems cleanly without throwing
    const sparseCases = new Array(1)
    Object.defineProperty(Array.prototype, 0, {
        value: { file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl', sha256: digest, renderers: ['pointsRender'], ids: [{ id: 'src/a' }] },
        configurable: true,
        writable: true,
    })
    try {
        const probs = framingCorpus.checkFixture({ inventory: { ids: { 'src/a': digest } }, cases: sparseCases }, () => dsl, () => ['a.dsl'])
        assert.ok(probs.some(p => /cases\[0\] is missing/.test(p)), `sparse cases must fail: ${probs.join('; ')}`)
    } finally {
        delete Array.prototype[0]
    }

    const sparseIds = new Array(1)
    Object.defineProperty(Array.prototype, 0, { value: { id: 'src/a' }, configurable: true, writable: true })
    try {
        const probs = framingCorpus.checkFixture(
            {
                inventory: { ids: { 'src/a': digest } },
                cases: [{
                    file: 'shaders/tests/fixtures/camera/framing-corpus/a.dsl',
                    sha256: Symbol('sha'),
                    renderers: ['pointsRender'],
                    ids: sparseIds,
                }],
            },
            () => dsl,
            () => ['a.dsl'],
        )
        assert.ok(probs.some(p => /does not hash/.test(p)), `Symbol sha256 must report hash mismatch: ${probs.join('; ')}`)
        assert.ok(probs.some(p => /invalid ID/.test(p)), `sparse ids must fail: ${probs.join('; ')}`)
    } finally {
        delete Array.prototype[0]
    }
})

test('validate-portable rejects blank positional paths, non-plain options, invalid backends, and blank locations', async () => {
    assert.throws(() => parseValidatePortableArgs(['   ']), /package|non-empty|path/i)

    const blankLoc = await validatePortable('   ')
    assert.equal(blankLoc.length, 1)
    assert.equal(blankLoc[0].code, 'missing-package')

    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, []), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, 'webgl2'), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, 42), TypeError)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: 'metal' }), /backend/i)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: '' }), /backend/i)
    await assert.rejects(() => validatePortable(DEFAULT_PACKAGE, { backend: 123 }), /backend/i)

    assert.deepEqual(await validatePortable(DEFAULT_PACKAGE, null), [])
    assert.deepEqual(await validatePortable(DEFAULT_PACKAGE, { backend: 'webgl2' }), [])
})

function withPrototypeEntries(proto, entries, fn) {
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

test('framing-corpus validates reference/stateSize/surface alignment inputs, migratedLineOffset, addShaders1Pragma, and validateSurfaceCaptureAndBinding', () => {
    const cleanDsl = 'search synth\nnoise().write(o0)\nrender(o0)\n'
    const baseCheck = { frame: 0, time: 0 }

    // 1. referenceInputProblems container, own-property, sparse-array, and Symbol formatting guards
    assert.throws(() => framingCorpus.referenceInputProblems(null, () => cleanDsl, baseCheck), /dense cases array/)
    assert.throws(() => framingCorpus.referenceInputProblems([], null, baseCheck), /readCase function/)
    assert.throws(() => framingCorpus.referenceInputProblems([], () => cleanDsl, null), /check object/)
    withPrototypeEntries(Object.prototype, { referenceInputs: [{}], file: 'inherited.dsl' }, () => {
        assert.deepEqual(framingCorpus.referenceInputProblems([{ ids: [{ id: 'case/ref' }] }], () => cleanDsl, baseCheck), [])
    })
    withPrototypeEntries(Array.prototype, { 0: { effect: 'synth/noise' } }, () => {
        const probs = framingCorpus.referenceInputProblems(
            [{ ids: [{ id: 'case/ref' }], file: 'a.dsl', referenceInputs: new Array(1) }],
            () => cleanDsl,
            baseCheck,
        )
        assert.ok(probs.some(p => /non-empty array/.test(p)))
    })
    const symRefProbs = framingCorpus.referenceInputProblems(
        [{ ids: [{ id: 'case/ref' }], file: Symbol('f'), referenceInputs: [{ effect: Symbol('e'), param: Object.create(null), line: 1 }] }],
        () => cleanDsl,
        baseCheck,
    )
    assert.ok(symRefProbs.length > 0)
    const missingSymFile = framingCorpus.referenceInputProblems(
        [{ ids: [{ id: 'case/ref' }], file: Symbol('missing'), referenceInputs: [{}] }],
        () => null,
        baseCheck,
    )
    assert.ok(missingSymFile.some(p => /missing case file Symbol\(missing\)/.test(p)))

    // 2. applyReferenceInputs guards
    assert.throws(() => framingCorpus.applyReferenceInputs(123, [], baseCheck), /program string/)
    assert.throws(() => framingCorpus.applyReferenceInputs(cleanDsl, 'bad', baseCheck), /dense referenceInputs array/)
    withPrototypeEntries(Array.prototype, { 0: {} }, () => {
        assert.throws(() => framingCorpus.applyReferenceInputs(cleanDsl, new Array(1), baseCheck), /dense referenceInputs array/)
    })
    const symItem = { effect: Symbol('fx'), param: Object.create(null), line: 1 }
    assert.throws(
        () => framingCorpus.applyReferenceInputs(cleanDsl, [symItem, symItem], baseCheck),
        /missing required key|entry must be|effect must be|Duplicate referenceInputs target Symbol(fx)/,
    )

    // 3. applySubstitutedReferenceInputs guards
    assert.throws(() => framingCorpus.applySubstitutedReferenceInputs(123, [], [], baseCheck), /program2x string/)
    assert.throws(() => framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [], [], baseCheck, []), /plain object/)
    assert.equal(framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [], [], baseCheck, null), cleanDsl)
    assert.throws(() => framingCorpus.applySubstitutedReferenceInputs(cleanDsl, 'bad', ['synth/noise'], baseCheck), /dense referenceInputs array/)
    assert.throws(() => framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [{ effect: 'synth/noise' }], 'synth/noise', baseCheck), /Set or dense array/)
    withPrototypeEntries(Object.prototype, { raw1x: 'search synth\nnoise((', effect: 'synth/noise' }, () => {
        assert.equal(framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [{}], ['synth/noise'], baseCheck, {}), cleanDsl)
        assert.throws(
            () => framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [{ effect: 'synth/noise' }], ['synth/noise'], baseCheck, {}),
            /missing required key param/,
        )
    })
    const symSubFx = Symbol('subfx')
    assert.throws(
        () => framingCorpus.applySubstitutedReferenceInputs(cleanDsl, [{ effect: symSubFx, param: Object.create(null), line: 1 }], new Set([symSubFx]), baseCheck),
        /missing required key source/,
    )

    // 4. migratedLineOffset guards
    assert.throws(() => framingCorpus.migratedLineOffset(123, cleanDsl), /raw1x and migrated2x strings/)
    assert.throws(() => framingCorpus.migratedLineOffset(cleanDsl, null), /raw1x and migrated2x strings/)

    // 5. stateSizeInputProblems guards
    assert.throws(() => framingCorpus.stateSizeInputProblems(null, () => cleanDsl), /dense cases array/)
    assert.throws(() => framingCorpus.stateSizeInputProblems([], null), /readCase function/)
    withPrototypeEntries(Object.prototype, { stateSizeInputs: [{}] }, () => {
        assert.deepEqual(
            framingCorpus.stateSizeInputProblems([{ ids: [{ id: 'case/ss' }], file: 'a.dsl' }], () => cleanDsl),
            [],
        )
    })
    withPrototypeEntries(Array.prototype, { 0: { effect: 'render/pointsEmit' } }, () => {
        const probs = framingCorpus.stateSizeInputProblems(
            [{ ids: [{ id: 'case/ss' }], file: 'a.dsl', stateSizeInputs: new Array(1) }],
            () => cleanDsl,
        )
        assert.ok(probs.some(p => /non-empty array/.test(p)))
    })
    const symStateProbs = framingCorpus.stateSizeInputProblems(
        [{ ids: [{ id: 'case/ss' }], file: 'a.dsl', stateSizeInputs: [{ effect: Symbol('e'), param: Object.create(null), line: 1 }] }],
        () => cleanDsl,
    )
    assert.ok(symStateProbs.length > 0)
    const missingSymStateFile = framingCorpus.stateSizeInputProblems(
        [{ ids: [{ id: 'case/ss' }], file: Symbol('missingSS') }],
        () => null,
    )
    assert.ok(missingSymStateFile.some(p => /missing case file Symbol\(missingSS\)/.test(p)))

    // 6. applyStateSizeInputs guards
    assert.throws(() => framingCorpus.applyStateSizeInputs(123, []), /program string/)
    assert.throws(() => framingCorpus.applyStateSizeInputs(cleanDsl, [], []), /plain object/)
    assert.equal(framingCorpus.applyStateSizeInputs(cleanDsl, [], null), cleanDsl)
    assert.throws(() => framingCorpus.applyStateSizeInputs(cleanDsl, [], { lineOffset: -1 }), RangeError)
    assert.throws(() => framingCorpus.applyStateSizeInputs(cleanDsl, [], { lineOffset: Number.NaN }), RangeError)
    withPrototypeEntries(Object.prototype, { lineOffset: -1 }, () => {
        assert.equal(framingCorpus.applyStateSizeInputs(cleanDsl, [], {}), cleanDsl)
    })
    assert.throws(() => framingCorpus.applyStateSizeInputs(cleanDsl, 'bad'), /dense stateSizeInputs array/)
    withPrototypeEntries(Array.prototype, { 0: {} }, () => {
        assert.throws(() => framingCorpus.applyStateSizeInputs(cleanDsl, new Array(1)), /dense stateSizeInputs array/)
    })
    assert.throws(
        () => framingCorpus.applyStateSizeInputs(cleanDsl, [symItem]),
        /missing required key|effect must be/,
    )

    // 7. surfaceInputProblems guards
    assert.throws(() => framingCorpus.surfaceInputProblems(null, () => cleanDsl, baseCheck), /dense cases array/)
    assert.throws(() => framingCorpus.surfaceInputProblems([], null, baseCheck), /readCase function/)
    assert.throws(() => framingCorpus.surfaceInputProblems([], () => cleanDsl, null), /check object/)
    withPrototypeEntries(Object.prototype, { surfaceInputs: [{}] }, () => {
        assert.deepEqual(framingCorpus.surfaceInputProblems([{ ids: [{ id: 'case/surf' }] }], () => cleanDsl, baseCheck), [])
    })
    withPrototypeEntries(Array.prototype, { 0: { effect: 'points/heightGrid' } }, () => {
        const probs = framingCorpus.surfaceInputProblems(
            [{ ids: [{ id: 'case/surf' }], file: 'a.dsl', surfaceInputs: new Array(1) }],
            () => cleanDsl,
            baseCheck,
        )
        assert.ok(probs.some(p => /non-empty array/.test(p)))
    })
    const symSurfProbs = framingCorpus.surfaceInputProblems(
        [{ ids: [{ id: 'case/surf' }], file: 'a.dsl', surfaceInputs: [{ effect: Symbol('e'), param: Object.create(null), line: 1 }] }],
        () => cleanDsl,
        baseCheck,
    )
    assert.ok(symSurfProbs.length > 0)
    const missingSymSurfFile = framingCorpus.surfaceInputProblems(
        [{ ids: [{ id: 'case/surf' }], file: Symbol('missingSurf'), surfaceInputs: [{}] }],
        () => null,
        baseCheck,
    )
    assert.ok(missingSymSurfFile.some(p => /missing case file Symbol\(missingSurf\)/.test(p)))

    // 8. validateSurfaceCaptureAndBinding plain-object, own-property, finite-range, and Symbol-formatting guards
    const digest = 'a'.repeat(64)
    const validExpected = {
        referenceVersion: '1.5.0',
        referenceGitHash: 'b'.repeat(40),
        effect: 'points/heightGrid',
        param: 'heightTex',
        surface: 'o1',
        width: 16,
        height: 16,
    }
    const validCapture = {
        version: '1.5.0',
        source: 'b'.repeat(40),
        effect: 'points/heightGrid',
        param: 'heightTex',
        surface: 'o1',
        width: 16,
        height: 16,
        format: 'rgba16f',
        byteLength: 16 * 16 * 8,
        sha256: digest,
        nonZeroTexels: 10,
        minValue: 0.0,
        maxValue: 1.0,
    }
    const validBinding = {
        width: 16,
        height: 16,
        format: 'rgba16f',
        uploadedSha256: digest,
        readbackSha256: digest,
    }
    assert.deepEqual(framingCorpus.validateSurfaceCaptureAndBinding(validCapture, validBinding, validExpected), [])
    assert.deepEqual(framingCorpus.validateSurfaceCaptureAndBinding([], validBinding, validExpected), ['missing captured surface metadata'])
    assert.deepEqual(framingCorpus.validateSurfaceCaptureAndBinding(validCapture, [], validExpected), ['missing leg surface binding metadata'])
    assert.deepEqual(framingCorpus.validateSurfaceCaptureAndBinding(validCapture, validBinding, null), ['missing expected surface capture metadata'])
    assert.deepEqual(framingCorpus.validateSurfaceCaptureAndBinding(validCapture, validBinding, []), ['missing expected surface capture metadata'])

    withPrototypeEntries(Object.prototype, {
        ...validCapture,
        ...validExpected,
        uploadedSha256: digest,
        readbackSha256: digest,
    }, () => {
        const probs = framingCorpus.validateSurfaceCaptureAndBinding({}, {}, validExpected)
        assert.ok(probs.some(p => /provenance mismatch/.test(p)))
        assert.ok(probs.some(p => /capture format/.test(p)))
        assert.ok(probs.some(p => /leg binding format/.test(p)))
        const expProbs = framingCorpus.validateSurfaceCaptureAndBinding(validCapture, validBinding, {})
        assert.ok(expProbs.some(p => /provenance mismatch/.test(p)))
    })

    assert.ok(
        framingCorpus.validateSurfaceCaptureAndBinding({ ...validCapture, nonZeroTexels: '10' }, validBinding, validExpected)
            .some(p => /constant or degenerate/.test(p)),
    )
    assert.ok(
        framingCorpus.validateSurfaceCaptureAndBinding({ ...validCapture, maxValue: Number.POSITIVE_INFINITY }, validBinding, validExpected)
            .some(p => /constant or degenerate/.test(p)),
    )
    assert.ok(
        framingCorpus.validateSurfaceCaptureAndBinding({ ...validCapture, minValue: Number.NEGATIVE_INFINITY }, validBinding, validExpected)
            .some(p => /constant or degenerate/.test(p)),
    )

    const symCapture = {
        version: Symbol('v'),
        source: Object.create(null),
        effect: Symbol('e'),
        param: Symbol('p'),
        surface: Symbol('s'),
        width: Symbol('w'),
        height: Symbol('h'),
        format: Symbol('f'),
        byteLength: Symbol('b'),
        sha256: Symbol('sha'),
        nonZeroTexels: Symbol('nz'),
        minValue: Symbol('mn'),
        maxValue: Symbol('mx'),
    }
    const symBinding = {
        width: Symbol('lw'),
        height: Symbol('lh'),
        format: Symbol('lf'),
        uploadedSha256: Symbol('lu'),
        readbackSha256: Symbol('lr'),
    }
    const symExpected = {
        referenceVersion: Symbol('ev'),
        referenceGitHash: Symbol('eg'),
        effect: Symbol('ee'),
        param: Symbol('ep'),
        surface: Symbol('es'),
        width: Symbol('ew'),
        height: Symbol('eh'),
    }
    const symSurfaceProbs = framingCorpus.validateSurfaceCaptureAndBinding(symCapture, symBinding, symExpected)
    assert.ok(symSurfaceProbs.length >= 6)

    // 9. addShaders1Pragma NUL guard
    assert.throws(() => framingCorpus.addShaders1Pragma('search synth\nnoise().write(o0)\0\n'), /NUL/)
})
