// The migration directive: a program on the 2.x line names the forward
// migration it is at, `migration <revision>`. It is a header line after search
// and before the first statement, at most once, in any order with gamut and
// seed. The unparser writes it after search and before gamut, and seed stays
// last.
import assert from 'node:assert/strict'
import test from 'node:test'
import { CanvasRenderer, compile, registerStarterOps, unparse } from '../src/index.js'
import { MIGRATION_REVISION, migrate } from '../src/lang/migration.js'
import { mergeIntoEnums } from '../src/lang/enums.js'
import noise from '../effects/synth/noise/definition.js'
import bloom from '../effects/filter/bloom/definition.js'

const renderer = new CanvasRenderer()
for (const [namespace, name, instance] of [['synth', 'Noise', noise], ['filter', 'Bloom', bloom]]) {
    const choices = renderer.registerEffectWithRuntime({ namespace, name, instance })
    if (choices && Object.keys(choices).length > 0) await mergeIntoEnums(choices)
}
registerStarterOps(['synth.noise'])

const errors = c => c.diagnostics.filter(d => d.severity === 'error')

function parseError(src) {
    try {
        compile(src)
    } catch (error) {
        return error
    }
    assert.fail(`expected a parse error for:\n${src}`)
}

const EXAMPLE = 'search synth, filter\nmigration 1\n\nnoise(scaleX: 4)\n  .bloom()\n  .write(o0)\n\nrender(o0)'

test('a program with a migration directive compiles with its revision, and one without has none', () => {
    const declared = compile(EXAMPLE)
    assert.deepEqual(errors(declared), [])
    assert.equal(declared.migration, 1)
    assert.equal(compile(EXAMPLE.replace('migration 1', 'migration 12')).migration, 12)
    const plain = compile(EXAMPLE.replace('migration 1\n', ''))
    assert.deepEqual(errors(plain), [])
    assert.equal('migration' in plain, false)
})

test('the directive may sit in any order with gamut and seed', () => {
    const headers = ['migration 2', 'gamut p3', 'seed 7']
    const orders = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]
    for (const order of orders) {
        const src = `search synth\n${order.map(i => headers[i]).join('\n')}\nnoise().write(o0)`
        const c = compile(src)
        assert.deepEqual(errors(c), [], src)
        assert.equal(c.migration, 2, src)
        assert.equal(c.gamut, 'p3', src)
        assert.equal(c.seed, 7, src)
    }
})

test('a second directive, a misplaced one or a value that is not a revision is a P013 error with a location', () => {
    for (const [src, message] of [
        ['search synth\nmigration 1\nmigration 1\nnoise().write(o0)', /Only one migration directive/],
        ['search synth\nnoise().write(o0)\nmigration 1', /must appear before other statements/],
        ['search synth\nlet a = 1\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
        ['search synth\npart edge {\n  .bloom()\n}\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
        ['search synth\ncamera(fov: 30)\nmigration 1\nnoise().write(o0)', /must appear before other statements/],
        ['migration 1\nsearch synth\nnoise().write(o0)', /must follow the search directive/],
        ['search synth\nmigration 0\nnoise().write(o0)', /whole number from 1 to 4294967295/],
        ['search synth\nmigration 1.5\nnoise().write(o0)', /whole number from 1 to 4294967295/],
        ['search synth\nmigration -1\nnoise().write(o0)', /whole number from 1 to 4294967295/],
        ['search synth\nmigration 4294967296\nnoise().write(o0)', /whole number from 1 to 4294967295/],
        ['search synth\nmigration one\nnoise().write(o0)', /whole number from 1 to 4294967295/],
        ['search synth\nmigration\nnoise().write(o0)', /whole number from 1 to 4294967295/],
    ]) {
        const error = parseError(src)
        assert.equal(error.diagnostic?.code, 'P013', src)
        assert.match(error.message, message, src)
        assert.match(error.message, /at line \d+ col \d+/, src)
    }
    // The location is the offending token's: the second directive, and the value.
    assert.deepEqual(parseError('search synth\nmigration 1\nmigration 1\nnoise().write(o0)').diagnostic.location, { line: 3, column: 1 })
    assert.deepEqual(parseError('search synth\nmigration 0\nnoise().write(o0)').diagnostic.location, { line: 2, column: 11 })
})

test('migration stays an ordinary name where a statement or a value can begin, and a comment may precede the directive', () => {
    const named = compile('search synth\nlet migration = 4\nnoise(scaleX: migration).write(o0)')
    assert.deepEqual(errors(named), [])
    assert.equal('migration' in named, false)
    const commented = compile('search synth\n// migrated by the 2.x engine\nmigration 1\nnoise().write(o0)')
    assert.deepEqual(errors(commented), [])
    assert.equal(commented.migration, 1)
    const call = compile('search synth\nmigration().write(o0)')
    assert.equal('migration' in call, false)
    assert.equal(call.diagnostics.some(d => d.code === 'P013'), false)
})

test('the unparser writes the directive after search and before gamut, with seed last, and the text survives a round trip', () => {
    assert.match(unparse(compile(EXAMPLE)), /^search synth, filter\nmigration 1\n\n/)
    assert.match(unparse(compile('search synth\nseed 7\ngamut p3\nmigration 3\nnoise().write(o0)')), /^search synth\nmigration 3\ngamut p3\nseed 7\n\n/)
    for (const src of [EXAMPLE, 'search synth\ngamut p3\nseed 7\nmigration 1\n\nnoise(scaleX: 4)\n  .write(o0)\n\nrender(o0)']) {
        const once = unparse(compile(src))
        const again = unparse(compile(once))
        assert.equal(again, once, src)
        assert.equal(compile(once).migration, 1)
    }
    assert.doesNotMatch(unparse(compile(EXAMPLE.replace('migration 1\n', ''))), /migration/)
})

test('migrate leaves programs with unsafe or overflowing migration revisions unchanged and preserves pragma precedence (GAP-701)', () => {
    const unsafeSrc = 'search synth\nmigration 9007199254740993\nnoise().out(o0)'
    const unsafeResult = migrate(unsafeSrc)
    assert.equal(unsafeResult.changed, false)
    assert.equal(unsafeResult.source, unsafeSrc)
    assert.deepEqual(unsafeResult.revision, { from: null, to: null })
    assert.equal(unsafeResult.report.length, 1)
    assert.equal(unsafeResult.report[0].kind, 'newer')
    assert.equal(unsafeResult.report[0].revision, '9007199254740993')
    assert.equal(
        unsafeResult.report[0].note,
        `The program is at migration revision 9007199254740993, after this engine's ${MIGRATION_REVISION}.`
    )

    const huge = '9'.repeat(400)
    const hugeSrc = `search synth\nmigration ${huge}\nnoise().out(o0)`
    const hugeResult = migrate(hugeSrc)
    assert.equal(hugeResult.changed, false)
    assert.equal(hugeResult.source, hugeSrc)
    assert.deepEqual(hugeResult.revision, { from: null, to: null })
    assert.equal(hugeResult.report.length, 1)
    assert.equal(hugeResult.report[0].kind, 'newer')
    assert.equal(hugeResult.report[0].revision, huge)
    assert.equal(
        hugeResult.report[0].note,
        `The program is at migration revision ${huge}, after this engine's ${MIGRATION_REVISION}.`
    )

    const pragmaSrc = 'search synth\nshaders 1\nmigration 9007199254740993\nnoise().out(o0)'
    const pragmaResult = migrate(pragmaSrc)
    assert.equal(pragmaResult.changed, false)
    assert.equal(pragmaResult.source, pragmaSrc)
    assert.equal(pragmaResult.report.length, 1)
    assert.equal(pragmaResult.report[0].kind, 'pragma')
})
