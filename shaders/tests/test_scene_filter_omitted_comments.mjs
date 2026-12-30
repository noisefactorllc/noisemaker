import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { registerOp } from '../src/lang/ops.js'

registerOp('synth.diagFilter', { name: 'diagFilter', args: [{ name: 'gain', type: 'float', default: 1 }] })

for (const [name, args, edits, markers] of [
    ['remove ID', '/* label */ _id: "old" /* end */', { _id: null }, ['/* label */', '/* end */']],
    ['clear skip', '/* off */ _skip: true, /* gain */ gain: 2 /* end */', { _skip: false },
        ['/* off */', '/* gain */', 'gain: 2', '/* end */']],
    ['clear both', '/* off */ _skip: true, // label\n_id: "old"', { _id: null, _skip: false },
        ['/* off */', '// label']],
    ['remove trailing ID', 'gain: 2, /* label */ _id: "old"', { _id: undefined },
        ['gain: 2', '/* label */']],
    ['change the next value', '// off\n_skip: true, gain: 2', { _skip: false, gain: 3 },
        ['// off', 'gain: 3']],
    ['keep the ID', '/* off */ _skip: true, /* label */ _id: "kept"', { _skip: false },
        ['/* off */', '/* label */', '_id: "kept"']],
    ['keep skip enabled', '/* label */ _id: "old", /* off */ _skip: true', { _id: null },
        ['/* label */', '/* off */', '_skip: true']],
    ['omit unannotated flags', '_skip: true, _id: "old"', { _skip: false, _id: null }, ['.diagFilter()']]
]) {
    test(`compiled scene filters retain comments when edits ${name}`, () => {
        const program = compile(`search synth
scene(mesh("box")).diagFilter(${args}).write(o0)
render(o0)`)
        assert.deepEqual(program.diagnostics, [])
        const original = unparse(program)
        const saved = unparse(program, { 1: edits })
        if (Object.hasOwn(edits, '_id')) assert.doesNotMatch(saved, /_id:/)
        if (Object.hasOwn(edits, '_skip')) assert.doesNotMatch(saved, /_skip:/)
        let last = -1
        for (const marker of markers) {
            assert.equal(saved.split(marker).length, 2, saved)
            assert.ok(saved.indexOf(marker) > last, saved)
            last = saved.indexOf(marker)
        }
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.equal(unparse(reopened), saved)
        assert.equal(unparse(program), original)
    })
}

for (const path of ['part', 'maybe']) {
    for (const [name, args, edits, markers] of [
        ['remove ID', '/* label */ _id: "old", /* gain */ gain: 2', { _id: null },
            ['/* label */', '/* gain */', 'gain: 2']],
        ['clear flags in reverse order', '/* off */ _skip: true, // label\n_id: "old", /* gain */ gain: 2',
            { _id: null, _skip: false, gain: 3 }, ['/* off */', '// label', '/* gain */', 'gain: 3']],
        ['promote a positional before a removed ID', '/* gain */ 2, /* label */ _id: "old"',
            { _id: null, gain: 3 }, ['/* gain */', 'gain: 3', '/* label */']],
        ['remove trailing ID', 'gain: 2, /* label */ _id: "old"', { _id: null },
            ['gain: 2', '/* label */']]
    ]) {
        test(`scene ${path} filters keep annotation order when edits ${name}`, () => {
            const filter = `.diagFilter(${args} /* end */)`
            const chain = path === 'part'
                ? `part layer { scene(mesh("box"))${filter}.write(o0) }\nuse(layer, _id: "first")`
                : `scene(mesh("box")) maybe(1) { ${filter} }.write(o0)`
            const program = compile(`search synth\n${chain}\nrender(o0)`)
            assert.deepEqual(program.diagnostics, [])
            const original = unparse(program)
            const saved = unparse(program, { 1: edits })
            assert.doesNotMatch(saved, /_id: "old"|_skip:/)
            let last = -1
            for (const marker of [...markers, '/* end */']) {
                assert.equal(saved.split(marker).length, 2, saved)
                assert.ok(saved.indexOf(marker) > last, saved)
                last = saved.indexOf(marker)
            }
            const reopened = compile(saved)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(unparse(reopened), saved)
            assert.equal(unparse(program), original)
        })
    }
}
