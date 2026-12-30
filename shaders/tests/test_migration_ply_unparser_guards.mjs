import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { compile } from '../src/lang/index.js'
import { lex } from '../src/lang/lexer.js'
import { migrate, migrateMeshAndLitCamera, rotationMatrix, writeMigrationDirective } from '../src/lang/migration.js'
import {
    drawKeyEffectName,
    drawKeyParamName,
    drawKeySplitParamName,
    isMergeOrRenameOrigin,
    revisionOf,
} from '../src/lang/migration-entries.js'
import { parse } from '../src/lang/parser.js'
import { encodeGaussianPly, GAUSSIAN_PLY_PROPERTIES } from '../src/runtime/gaussian-ply.js'
import { formatValue, unparse } from '../src/lang/unparser.js'

function withArrayPrototypePollution(entries, fn) {
    const previous = new Map()
    for (const [key, value] of Object.entries(entries)) {
        previous.set(key, Object.getOwnPropertyDescriptor(Array.prototype, key))
        Object.defineProperty(Array.prototype, key, {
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
            if (desc) {
                Object.defineProperty(Array.prototype, key, desc)
            } else {
                delete Array.prototype[key]
            }
        }
    }
}

test('migration directive writer enforces the parser revision range', () => {
    const src = 'search synth\nnoise().write(o0)\nrender(o0)'
    for (const revision of [0, 4294967296]) {
        assert.throws(() => writeMigrationDirective(src, revision), RangeError)
    }
    for (const revision of [1, 4294967295]) {
        assert.equal(parse(lex(writeMigrationDirective(src, revision))).migration.value, revision)
    }
})

test('migration applies only revisions that can be saved and parsed', () => {
    const src = 'search synth\nscene(mesh("box")).write(o0)\nrender(o0)'
    const applied = []
    const entries = [4294967296, 4294967295].map(revision => ({
        revision,
        kind: 'rule',
        apply(source) {
            applied.push(revision)
            return { source }
        },
    }))
    const result = migrate(src, { entries })
    assert.deepEqual(applied, [4294967295])
    assert.equal(revisionOf(entries), 4294967295)
    assert.equal(parse(lex(result.source)).migration.value, 4294967295)
    assert.equal(migrate(result.source, { entries }).changed, false)
    assert.equal(migrate(src, { entries: [entries[0]] }).source, src)
    assert.deepEqual(applied, [4294967295])
})

test('camera migration preserves the program on coincident float32 camera points', () => {
    for (const renderer of ['meshRender', 'renderLit3d']) {
        const src = 'search synth, render\nmigration 4\ncamera(pos: [1, 0, 0], target: [1.000000001, 0, 0])\n' +
            `noise().${renderer}().write(o0)\nrender(o0)`
        const result = migrateMeshAndLitCamera(src)
        assert.equal(result.failed, true)
        assert.equal(result.source, src)
        assert.equal(result.report.at(-1).input, 'target')
    }
})

test('migration keeps the shader pragma intact when a namespace is appended earlier', () => {
    const entries = [
        { kind: 'rule', revision: 2, name: 'moveEffects' },
        { kind: 'renameEffect', revision: 2, from: 'synth.noise', to: 'filter.noise' },
    ]
    const input = 'search user, synth\nshaders 2.0\nnoise().write(o0)'
    const result = migrate(input, { entries })
    assert.equal(result.source, 'search user, synth, filter\nshaders 2.0\nmigration 2\nnoise().write(o0)')
})

test('migration reads a commented seed and revision without inserting another directive', () => {
    const source = 'search synth\nseed /* s */ 42\nmigration /* v */ 999\nnoise().write(o0)'
    const result = migrate(source)
    assert.equal(result.source, source)
    assert.equal(result.revision.from, 999)
})

test('inline comments separate search namespaces and directive values from their names', () => {
    const ast = parse(lex([
        'search /* first */ synth /* before */ , /* next */ filter',
        'gamut /* color */ p3',
        'seed /* seed */ 42',
        'migration /* version */ 2',
        'noise().write(o0)',
    ].join('\n')))
    assert.deepEqual(ast.namespace.searchOrder, ['synth', 'filter'])
    assert.equal(ast.seed.value, 42)
    assert.equal(ast.migration.value, 2)
    assert.equal(ast.gamut.value, 'p3')
    assert.doesNotThrow(() => parse(lex('search synth\nseed /* call */ ().write(o0)')))
})

test('camera migration inserts a live camera before the program body across header separators', () => {
    for (const renderer of ['renderLandscape3d()', 'meshRender(rotateX: 0.5)']) {
        for (const separator of ['; ', '\r', '\r\n', ' /* header\ncomment */\n']) {
            const source = 'search synth, render' + separator + 'noise().' + renderer + '.write(o0)' + separator + 'render(o0)'
            parse(lex(source))
            const { source: result } = migrate(source)
            assert.equal(parse(lex(result)).cameraStatements?.length, 1)
            assert.ok(result.indexOf('camera(') < result.indexOf('noise('))
            assert.equal(migrate(result).source, result)
        }
    }
})

test('camera migration copies only indentation when a shared binding needs a distinct transform', () => {
    for (const renderer of ['pointsRender', 'meshRender']) {
        for (const separator of ['; ', '\r', '\n    ']) {
            const source = [
                'search synth, render',
                'let motion = osc()',
                'noise(scale: motion).' + renderer + '(rotateX: motion).write(o0)',
                'render(o0)',
            ].join(separator)
            const { source: result } = migrate(source)
            assert.equal(result.match(/search synth, render/g)?.length, 1)
            assert.deepEqual(parse(lex(result)).vars.map(v => v.name), ['motion', 'motionRotation'])
            assert.ok(result.includes('noise(scale: motion)'))
            assert.ok(result.includes('rotation: vec3(motionRotation,'))
            assert.equal(migrate(result).source, result)
        }
    }
})

test('migration dispatches a rule once using the original priority and revision', () => {
    const src = 'search synth\nnoise().write(o0)\n'
    const applied = []
    let revisions = 0, priorities = 0
    const rule = {
        kind: 'rule',
        get revision() { revisions++; return 2 },
        get pragmaFirst() { return ++priorities === 1 },
        apply(source, { entries, revision }) {
            assert.equal(this, rule)
            assert.equal(entries[0], rule)
            applied.push(revision)
            return { source }
        },
    }
    const other = { kind: 'rule', revision: 1, apply(source) { applied.push(1); return { source } } }
    const result = migrate(src, { entries: [rule, other] })
    assert.deepEqual(applied, [2, 1])
    assert.deepEqual(result.revision, { from: 0, to: 2 })
    assert.deepEqual([revisions, priorities], [1, 1])
})

test('built-in migration rules use the same own rename fields throughout', () => {
    const src = 'search synth\nnoise().write(o0)\n'
    const move = { kind: 'rule', name: 'moveEffects', revision: 1 }
    let kinds = 0, revisions = 0, origins = 0, targets = 0
    const rename = {
        get kind() { kinds++; return 'renameEffect' },
        get revision() { revisions++; return 1 },
        get from() { origins++; return 'synth.noise' },
        get to() { targets++; return 'synth.newNoise' },
    }
    const result = migrate(src, { entries: [rename, move] })
    assert.ok(result.source.includes('newNoise()'))
    assert.deepEqual([kinds, revisions, origins, targets], [1, 1, 1, 1])
    const inherited = Object.create({ kind: 'renameEffect', from: 'synth.noise', to: 'synth.other' })
    inherited.revision = 1
    assert.equal(migrate(src, { entries: [inherited, move] }).source, writeMigrationDirective(src, 1))
})

test('migration bounds the entry list before reading custom rule slots', () => {
    const entries = []
    const extra = { kind: 'rule', revision: 2, apply(source) { return { source, report: ['extra'] } } }
    Object.defineProperty(entries, 0, { get() {
        entries.push(extra)
        return { kind: 'rule', revision: 1, apply(source) { return { source } } }
    } })
    const result = migrate('search synth\nnoise().write(o0)\n', { entries })
    assert.equal(result.revision.to, 1)
    assert.deepEqual(result.report, [])
})

test('migration bounds the original report before invoking report getters', () => {
    const report = []
    Object.defineProperty(report, 0, { get() { report.push('extra'); return 'original' } })
    const rule = { kind: 'rule', revision: 1, apply(source) { return { source, report } } }
    const result = migrate('search synth\nnoise().write(o0)\n', { entries: [rule] })
    assert.deepEqual(result.report, ['original'])
})

test('migration rotation uses the intrinsic vector length across realms', () => {
    const degrees = runInNewContext('new Float32Array([12, 34, 56])')
    Object.defineProperty(degrees, 'length', { get() { throw new Error('read shadow length') } })
    assert.deepEqual(rotationMatrix(degrees), rotationMatrix([12, 34, 56]))
    const longer = new Float32Array(4)
    Object.defineProperty(longer, 'length', { value: 3 })
    assert.throws(() => rotationMatrix(longer), TypeError)
    const view = runInNewContext('new DataView(new ArrayBuffer(4))')
    Object.assign(view, { length: 3, 0: 12, 1: 34, 2: 56 })
    assert.throws(() => rotationMatrix(view), TypeError)
})

test('migration ignores buffer views as rules and rejects them as rule results', () => {
    const src = 'search synth\nscene(mesh("box")).write(o0)\nrender(o0)'
    const view = Object.assign(new DataView(new ArrayBuffer(4)), {
        kind: 'rule', revision: 1, apply() { assert.fail('called a buffer view') },
    })
    assert.equal(migrate(src, { entries: [view] }).source, src)
    const result = Object.assign(new Uint8Array(1), { source: src })
    const rule = { kind: 'rule', revision: 1, apply() { return result } }
    assert.throws(() => migrate(src, { entries: [rule] }), /apply must return an object/)
})

test('migration rotation vectors require own numeric components', () => {
    const degrees = [0, 0]
    degrees.length = 3
    Object.setPrototypeOf(degrees, Object.assign(Object.create(Array.prototype), { 2: 40 }))
    assert.throws(() => rotationMatrix(degrees), RangeError)
    assert.deepEqual(rotationMatrix(new Float32Array([0, 0, 40])), rotationMatrix([0, 0, 40]))
})

test('migrate skips sparse/Array/inherited entries while supporting ES6 class-instance custom rules', () => {
    const src = 'search synth\nnoise().write(o0)\n'
    const sparseEntries = new Array(1)
    withArrayPrototypePollution({
        0: { revision: 1, kind: 'rule', name: 'bad', apply: () => ({ source: 'mutated' }) },
    }, () => {
        const res = migrate(src, { entries: sparseEntries })
        assert.equal(res.changed, false)
        assert.equal(res.source, src)
    })

    const arrayRule = Object.assign([], {
        revision: 1,
        kind: 'rule',
        name: 'arr',
        apply: () => ({ source: 'mutated' }),
    })
    assert.equal(migrate(src, { entries: [arrayRule] }).changed, false)

    const inheritedRule = Object.create({
        revision: 1,
        kind: 'rule',
        name: 'inh',
        apply: () => ({ source: 'mutated' }),
    })
    assert.equal(migrate(src, { entries: [inheritedRule] }).changed, false)

    class ClassMigrationRule {
        constructor() {
            this.revision = 1
            this.kind = 'rule'
            this.name = 'classRule'
            this.suffix = '// class-applied\n'
        }
        apply(text) {
            return { source: text + this.suffix, report: [] }
        }
    }
    const classRes = migrate(src, { entries: [new ClassMigrationRule()] })
    assert.equal(classRes.changed, true)
    assert.equal(classRes.revision.to, 1)
    assert.match(classRes.source, /\/\/ class-applied/)
})

test('migrate ignores Object.prototype pollution on rule.apply and rule result flags', () => {
    const src = 'search synth\nnoise().write(o0)\n'
    Object.defineProperty(Object.prototype, 'apply', {
        value: () => ({ source: 'hijacked', report: [] }),
        configurable: true,
        writable: true,
    })
    try {
        assert.throws(
            () => migrate(src, { entries: [{ revision: 1, kind: 'rule', name: 'unknownRule' }] }),
            /no migration rule named 'unknownRule'/
        )
    } finally {
        delete Object.prototype.apply
    }

    Object.defineProperty(Object.prototype, 'pragma', {
        value: true,
        configurable: true,
        writable: true,
    })
    try {
        const res = migrate(src, {
            entries: [{ revision: 1, kind: 'rule', name: 'custom', apply: (text) => ({ source: text + '// ok\n', report: [] }) }]
        })
        assert.equal(res.changed, true)
        assert.equal(res.revision.to, 1)
        assert.match(res.source, /migration 1/)
    } finally {
        delete Object.prototype.pragma
    }
})

test('migration-entries.js validates integer revisions and non-empty string origin fields', () => {
    assert.equal(revisionOf([{ revision: 12.5 }, { revision: -1 }, { revision: 3 }]), 3)
    assert.equal(drawKeyEffectName('synth.x', [{ kind: 'renameEffect', from: 123, to: 'synth.x' }]), 'synth.x')
    assert.equal(drawKeyEffectName('synth.x', [{ kind: 'renameEffect', from: '', to: 'synth.x' }]), 'synth.x')
    assert.equal(drawKeyParamName('synth.x', 'p', [{ kind: 'renameParam', op: 'synth.x', from: 123, to: 'p' }]), 'p')
    assert.equal(drawKeySplitParamName('a', 'b', 'p', [{ kind: 'splitParam', fromOp: 'a', toOp: 'b', toParam: 'p', fromParam: 42 }]), 'p')
    assert.equal(isMergeOrRenameOrigin('a', 'b', [{ kind: 'renameEffect', from: 'a', to: 99 }]), false)
})

test('encodeGaussianPly rejects sparse propertyOrder holes under Array.prototype pollution', () => {
    const vertex = Object.fromEntries(GAUSSIAN_PLY_PROPERTIES.map((k) => [k, 0]))
    const sparseOrder = new Array(GAUSSIAN_PLY_PROPERTIES.length)
    for (let i = 1; i < GAUSSIAN_PLY_PROPERTIES.length; i++) {
        sparseOrder[i] = GAUSSIAN_PLY_PROPERTIES[i]
    }
    withArrayPrototypePollution({ 0: GAUSSIAN_PLY_PROPERTIES[0] }, () => {
        assert.throws(
            () => encodeGaussianPly([vertex], { propertyOrder: sparseOrder }),
            (err) => err && err.code === 'invalid-property-order'
        )
    })
})

test('unparser rejects foreign non-numeric views like their local equivalents', () => {
    for (const expr of ['new BigInt64Array([1n, 2n, 3n])', 'new BigUint64Array(0)', 'new DataView(new ArrayBuffer(8))']) {
        assert.throws(() => formatValue(runInNewContext(expr), { type: 'vec3' }), TypeError)
    }
})

test('unparser uses the actual numeric view regardless of shadowed metadata or iterator', () => {
    const vector = runInNewContext('new Float32Array([0, 0.5, 1])')
    vector[Symbol.iterator] = () => [3, 4, 5].values()
    assert.equal(formatValue(vector, { type: 'vec3' }), 'vec3(0, 0.5, 1)')
    Object.defineProperties(vector, {
        length: { get() { throw new Error('shadow length') } },
        buffer: { get() { throw new Error('shadow buffer') } },
    })
    assert.equal(formatValue(vector, { type: 'color' }), '#0080ff')
    const buffer = new ArrayBuffer(8, { maxByteLength: 8 })
    const fixed = new Uint8Array(buffer, 2, 3)
    buffer.resize(1)
    assert.throws(() => formatValue(fixed, { type: 'vec3' }), TypeError)
})

test('color formatting uses the original channels without a second read', () => {
    let reads = 0
    const rgb = [1, 0, 0]
    Object.defineProperty(rgb, 0, { get() { return ++reads === 1 ? 1 : 4 } })
    assert.equal(formatValue(rgb, { type: 'color' }), '#ff0000')
    assert.equal(reads, 1)
})

test('array-like color inputs read an own extent once and skip inherited channels', () => {
    const incomplete = { length: 2, 1: 4 }
    const inherited = Object.assign(Object.create({ 0: 55 }), incomplete)
    assert.equal(formatValue(inherited), formatValue(incomplete))
    let reads = 0
    const rgb = { 0: 1, 1: 0, 2: 0, get length() { reads++; return 3 } }
    assert.equal(formatValue(rgb, { type: 'color' }), '#ff0000')
    assert.equal(reads, 1)
})

test('formatValue only emits complete geometry and numeric vector values', () => {
    assert.equal(formatValue('', { type: 'geometry' }), 'none')
    assert.equal(formatValue({}, { type: 'geometry', default: 'geo3' }), 'geo3')
    assert.equal(formatValue({ 0: 1e-8, 1: NaN, length: 2 }), 'vec2(0.00000001, 0 / 0)')
    assert.equal(formatValue({ 0: 1, 1: Infinity, 2: -0, length: 3 }), 'vec3(1, 1 / 0, -0)')
    assert.throws(() => formatValue(new DataView(new ArrayBuffer(8)), { type: 'vec3' }), TypeError)
})

test('raw MIDI and audio identifier text is preserved as a quoted device identity', () => {
    for (const type of ['Midi', 'Audio']) {
        const fields = { type, channel: { type: 'Number', value: 1 },
            name: { type: 'Ident', name: 'Controller' }, id: { type: 'Ident', name: 'port' } }
        const value = formatValue(fields)
        assert.match(value, /name: "Controller", id: "port"/)
        const arg = parse(lex(`search synth\nnoise(scale: ${value}).write(o0)`)).plans[0].chain[0].kwargs.scale
        assert.equal(arg.name.value, 'Controller')
        assert.equal(arg.id.value, 'port')
    }
})

test('unary expressions keep their operator and group binary operands', () => {
    const arg = { type: 'Binary', op: '+', left: { type: 'Number', value: 2 }, right: { type: 'Number', value: 1 } }
    for (const op of ['+', '-']) {
        const expr = { type: 'Unary', op, arg }
        assert.equal(unparse({ plans: [], vars: [{ name: 'x', expr }] }).trim(), `let x = ${op}(2 + 1)`)
    }
})

test('string output preserves raw and escaped carriage returns through the lexer', () => {
    for (const [value, quote] of [['a\rb', '"""'], ['a\\\rb', '"'], ['a\\\\\rb', '"""']]) {
        const literal = formatValue(value)
        assert.equal(literal, quote + value + quote)
        assert.equal(lex(literal)[0].lexeme, value)
        const program = unparse({ plans: [], vars: [{ name: 'x', expr: { type: 'String', value } }] })
        assert.equal(lex(program).find(token => token.type === 'STRING').lexeme, value)
    }
    assert.throws(() => formatValue('a"""\rb'), /cannot represent value as a DSL string literal/)
})

test('string literals round-trip raw content or report an unrepresentable value', () => {
    for (const value of ['say "hello"', "isn't", 'tail\\', '"quoted" and \'quoted\'!', 'x\ny', '"""\\"', '"""\\\r\nline']) {
        const source = formatValue(value, { type: 'string' })
        const tokens = lex(source)
        assert.equal(tokens[0].type, 'STRING')
        assert.equal(tokens[0].lexeme, value)
        assert.equal(tokens[1].type, 'EOF')
    }
    for (const value of ['it\'s "hi"', 'line\n"""', '""" and \'']) {
        assert.throws(() => formatValue(value, { type: 'string' }), /cannot represent.*string/)
    }
})

test('saving a scene keeps only authored header directives and camera statements', () => {
    const body = 'scene(mesh("box")).write(o0)\nrender(o0)'
    const plain = compile('search synth\n' + body)
    const authored = compile('search synth\nmigration 12\nseed 31\ncamera(fov: 37)\n' + body)
    const expected = unparse(plain)
    const inherited = Object.assign(Object.create({
        cameraStatement: authored.cameraStatement,
        shaders: '2.0',
        migration: 999,
        gamut: 'srgb',
        seed: 12291,
        directiveComments: { search: ['// absent'] }
    }), plain)
    assert.equal(unparse(inherited), expected)
    assert.equal(migrate(unparse(inherited)).source, migrate(expected).source)

    const saved = unparse(authored)
    assert.match(saved, /^search synth\nmigration 12\nseed 31\n/)
    assert.match(saved, /camera\(fov: 37\)/)
    assert.equal(unparse(compile(saved)), saved)
    assert.match(unparse(authored, {}, { omitSearchDirective: true }), /^migration 12\nseed 31\n/)
})

test('saving a scene skips inherited header getters, including directive comments', () => {
    const trap = () => { throw new Error('inherited header read') }
    const program = Object.create(null)
    for (const key of ['searchNamespaces', 'shaders', 'migration', 'gamut', 'seed', 'cameraStatement']) {
        Object.defineProperty(program, key, { get: trap })
    }
    const compiled = Object.assign(Object.create(program), { plans: [] })
    assert.equal(unparse(compiled), '')
    const directiveComments = Object.create({ get search() { return trap() } })
    assert.equal(unparse({ plans: [], searchNamespaces: ['synth'], directiveComments }).trim(), 'search synth')
})

test('unparse rejects Array compiled input and ignores Array options/overrides', () => {
    const arrayCompiled = Object.assign([], {
        searchNamespaces: ['synth'],
        plans: [],
    })
    assert.equal(unparse(arrayCompiled), '')

    const arrayOptions = Object.assign([], { omitSearchDirective: true })
    const out = unparse({ searchNamespaces: ['synth'], plans: [] }, [], arrayOptions)
    assert.match(out, /^search synth/)
})

test('migration bounds external entries and reports before reading array slots', () => {
    const source = 'search synth\nnoise().write(o0)\n'
    for (const length of [Infinity, 2 ** 32, NaN, -1, 1.5]) {
        const invalid = new Proxy([], {
            get(target, key, receiver) {
                return key === 'length' ? length : Reflect.get(target, key, receiver)
            },
            getOwnPropertyDescriptor() { assert.fail('inspected invalid array') }
        })
        assert.equal(migrate(source, { entries: invalid }).source, source)
        const rule = { kind: 'rule', revision: 1, apply: text => ({ source: text, report: invalid }) }
        assert.deepEqual(migrate(source, { entries: [rule] }).report, [])
    }
})

test('migration entries and rule reports use own array slots', () => {
    const source = 'search synth\nnoise().write(o0)\n'
    const entries = [{ kind: 'rule', revision: 1, apply: text => ({ source: text, report: ['ok'], failed: true }) }]
    const previous = Object.getOwnPropertyDescriptor(Array.prototype, '0')
    let result
    try {
        Object.defineProperty(Array.prototype, '0', {
            configurable: true,
            set() { throw new Error('inherited slot') }
        })
        result = migrate(source, { entries })
    } finally {
        if (previous) Object.defineProperty(Array.prototype, '0', previous)
        else delete Array.prototype[0]
    }
    assert.deepEqual(result.report, ['ok'])
})

test('rotationMatrix diagnoses malformed lengths without stringifying invalid arrays', () => {
    let stringified = false
    const invalid = new Proxy([], {
        get(target, key, receiver) {
            if (key === 'length') return Infinity
            if (key === 'toString') return () => { stringified = true; return 'invalid' }
            return Reflect.get(target, key, receiver)
        }
    })
    assert.throws(() => rotationMatrix(invalid), /3-element numeric vector/)
    assert.equal(stringified, false)
})

function withInheritedArraySetter(fn, slot = 0) {
    const length = Array.prototype.length
    const original = Object.getOwnPropertyDescriptor(Array.prototype, slot)
    try {
        Object.defineProperty(Array.prototype, slot, {
            configurable: true,
            set() { throw new Error('inherited slot') },
        })
        return fn()
    } finally {
        if (original) Object.defineProperty(Array.prototype, slot, original)
        else delete Array.prototype[slot]
        Array.prototype.length = length
    }
}

test('camera migration keeps edits and reports under inherited slot setters', () => {
    for (const renderer of ['renderLandscape3d()', 'meshRender(rotateX: 0.5)', 'renderLit3d()']) {
        const source = 'search synth, render\nnoise().' + renderer + '.write(o0)\nrender(o0)'
        const expected = migrate(source)
        assert.notEqual(expected.source, source)
        assert.match(expected.source, /^camera\(pos:/m)
        assert.deepEqual(expected.report.map(item => item.kind),
            renderer === 'renderLandscape3d()' ? ['case', 'case'] : [])
        for (const slot of [0, 1]) {
            assert.deepEqual(withInheritedArraySetter(() => migrate(source), slot), expected)
        }
    }
})

test('effect renames preserve the pragma and namespace under inherited slot setters', () => {
    const entries = [
        { kind: 'rule', revision: 2, name: 'moveEffects' },
        { kind: 'renameEffect', revision: 2, from: 'synth.noise', to: 'filter.noise' },
    ]
    const input = 'search user, synth\nshaders 2.0\nnoise().write(o0)'
    for (const slot of [0, 1]) {
        const result = withInheritedArraySetter(() => migrate(input, { entries }), slot)
        assert.equal(result.source, 'search user, synth, filter\nshaders 2.0\nmigration 2\nnoise().write(o0)')
    }
})

test('camera migration retains failure diagnostics under inherited slot setters', () => {
    const source = 'search synth, render\nmigration 4\ncamera(pos: [1, 0, 0], target: [1.000000001, 0, 0])\n' +
        'noise().meshRender().write(o0)\nrender(o0)'
    const expected = migrateMeshAndLitCamera(source)
    assert.equal(expected.failed, true)
    for (const slot of [0, 1]) {
        assert.deepEqual(withInheritedArraySetter(() => migrateMeshAndLitCamera(source), slot), expected)
    }
})

test('migration dispatch reads the captured rule list without array iteration', () => {
    const source = 'search synth\nnoise().write(o0)'
    const rule = { revision: 1, kind: 'rule', apply: text => ({ source: text, report: ['ok'] }) }
    const original = Object.getOwnPropertyDescriptor(Array.prototype, Symbol.iterator)
    let result
    try {
        Object.defineProperty(Array.prototype, Symbol.iterator, {
            configurable: true,
            get() { throw new Error('unexpected array iteration') },
        })
        result = migrate(source, { entries: [rule] })
    } finally {
        Object.defineProperty(Array.prototype, Symbol.iterator, original)
    }
    assert.deepEqual(result.report, ['ok'])
    assert.equal(result.source, 'search synth\nmigration 1\nnoise().write(o0)')
})

test('migration visits calls added by successive partial bindings', () => {
    const source = [
        'search vj',
        'migration 11',
        'let base = tessera',
        'let tile = base(zoom: 0.25)',
        'let fixed = tile(phase: 0.5)',
        'fixed(backdrop: 0.35).write(o0)',
        'render(o0)',
    ].join('\n')
    const result = migrate(source)
    assert.equal(result.source, source.replace('migration 11', 'migration 12').replace('backdrop:', 'bgAlpha:'))
    assert.deepEqual(result.report.map(entry => entry.line), [6])
})
