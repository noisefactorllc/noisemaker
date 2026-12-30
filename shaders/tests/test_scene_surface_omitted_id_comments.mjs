import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'

const SURFACE_CASES = [
    [
        'write',
        1,
        (body) => `search synth
scene(mesh("box")).write(${body})
render(o0)`,
        (body) => `search synth
part layer {
  scene(mesh("box")).write(${body})
}
use(layer)
render(o0)`,
        '/* s */ o0, /* lid */ _id: "old" /* end */',
        'o0, /* lid */ _id: "old"',
        'o0, _id: "old"',
        ['/* s */', 'o0', '/* lid */', '/* end */'],
        '.write(o0)',
    ],
    [
        'write3d',
        1,
        (body) => `search synth
scene(mesh("box")).write3d(${body})
render(o0)`,
        (body) => `search synth
part layer {
  scene(mesh("box")).write3d(${body})
}
use(layer)
render(o0)`,
        '/* t */ vol0, /* g */ geo0, /* lid */ _id: "old" /* end */',
        'vol0, geo0, /* lid */ _id: "old"',
        'vol0, geo0, _id: "old"',
        ['/* t */', 'vol0', '/* g */', 'geo0', '/* lid */', '/* end */'],
        '.write3d(vol0, geo0)',
    ],
    [
        'read',
        2,
        (body) => `search synth
scene(mesh("box")).write(o1)
read(${body}).write(o0)
render(o0)`,
        (body) => `search synth
part layer {
  scene(mesh("box")).write(o1)
  read(${body}).write(o0)
}
use(layer)
render(o0)`,
        '/* s */ o1, /* lid */ _id: "old" /* end */',
        'o1, /* lid */ _id: "old"',
        'o1, _id: "old"',
        ['/* s */', 'o1', '/* lid */', '/* end */'],
        'read(o1)',
    ],
    [
        'read3d',
        2,
        (body) => `search synth
scene(mesh("box")).write3d(vol0, geo0)
read3d(${body}).write(o0)
render(o0)`,
        (body) => `search synth
part layer {
  scene(mesh("box")).write3d(vol0, geo0)
  read3d(${body}).write(o0)
}
use(layer)
render(o0)`,
        '/* t */ vol0, /* g */ geo0, /* lid */ _id: "old" /* end */',
        'vol0, geo0, /* lid */ _id: "old"',
        'vol0, geo0, _id: "old"',
        ['/* t */', 'vol0', '/* g */', 'geo0', '/* lid */', '/* end */'],
        'read3d(vol0, geo0)',
    ],
]

function assertSurfaceOrder(text, callPrefix, markers, uniqueComments, context) {
    for (const comment of uniqueComments) {
        assert.equal(text.split(comment).length, 2, `expected ${comment} once (${context}):\n${text}`)
    }
    const start = text.indexOf(callPrefix)
    assert.ok(start >= 0, `expected ${callPrefix} (${context}):\n${text}`)
    const end = text.indexOf(')', start)
    assert.ok(end > start, `expected closing paren for ${callPrefix} (${context}):\n${text}`)
    const slice = text.slice(start, end + 1)
    let lastPos = -1
    for (const marker of markers) {
        const pos = slice.indexOf(marker, lastPos + 1)
        assert.ok(pos > lastPos, `expected ${marker} in order inside ${callPrefix} (${context}):\n${slice}`)
        lastPos = pos
    }
}

for (const [name, stepIdx, buildCompiled, buildPart, fullBody, noEndBody, plainBody, markers, compactCall] of SURFACE_CASES) {
    const callPrefix = name.startsWith('write') ? `.${name}(` : `${name}(`
    const commentMarkers = markers.filter(m => m.startsWith('/*'))
    test(`compiled ${name} retains _id annotation on _id: null removal matching part control`, () => {
        for (const [scope, build] of [['compiled', buildCompiled], ['part', buildPart]]) {
            const program = compile(build(fullBody))
            assert.deepEqual(program.diagnostics, [])

            const removed = unparse(program, { [stepIdx]: { _id: null } })
            assert.ok(!removed.includes('_id:'), `expected _id removed (${name}, ${scope}):\n${removed}`)
            assertSurfaceOrder(removed, callPrefix, markers, commentMarkers, `${name}, ${scope}, with end`)

            const reopened = compile(removed)
            assert.deepEqual(reopened.diagnostics, [])
            assert.equal(unparse(reopened), removed)

            // No mutation: original program still serializes with _id: "old"
            const untouched = unparse(program)
            assert.ok(untouched.includes('_id: "old"'), untouched)
            assert.ok(untouched.includes('/* lid */'), untouched)

            // Edited string _id keeps /* lid */ before _id: "new"
            const renamed = unparse(program, { [stepIdx]: { _id: 'new' } })
            assert.ok(renamed.includes('/* lid */') && renamed.includes('_id: "new"'), renamed)
            assert.ok(renamed.indexOf('/* lid */') < renamed.indexOf('_id: "new"'), renamed)
            assert.equal(unparse(compile(renamed)), renamed)

            // Removing _id when there is no trailing /* end */ still preserves /* lid */
            const noEndProgram = compile(build(noEndBody))
            assert.deepEqual(noEndProgram.diagnostics, [])
            const removedNoEnd = unparse(noEndProgram, { [stepIdx]: { _id: null } })
            assert.ok(!removedNoEnd.includes('_id:'), removedNoEnd)
            assert.equal(removedNoEnd.split('/* lid */').length, 2, removedNoEnd)
            assert.equal(unparse(compile(removedNoEnd)), removedNoEnd)

            // Plain unannotated _id removal stays compact
            const plainProgram = compile(build(plainBody))
            assert.deepEqual(plainProgram.diagnostics, [])
            const removedPlain = unparse(plainProgram, { [stepIdx]: { _id: null } })
            assert.ok(removedPlain.includes(compactCall), removedPlain)
            assert.ok(!removedPlain.includes('_id:'), removedPlain)
            assert.equal(unparse(compile(removedPlain)), removedPlain)
        }
    })
}

test('compiled read and read3d keep _id and _skip annotations together and leave _skip controls unchanged', () => {
    const readWithSkip = compile(`search synth
scene(mesh("box")).write(o1)
read(/* s */ o1, /* lid */ _id: "old", /* sk */ _skip: true /* end */).write(o0)
render(o0)`)
    assert.deepEqual(readWithSkip.diagnostics, [])
    const removedIdKeepSkip = unparse(readWithSkip, { 2: { _id: null } })
    assert.ok(!removedIdKeepSkip.includes('_id:'), removedIdKeepSkip)
    assertSurfaceOrder(removedIdKeepSkip, 'read(', ['/* s */', 'surface: o1', '_skip: true', '/* lid */', '/* sk */', '/* end */'], ['/* s */', '/* lid */', '/* sk */', '/* end */'], 'read _id:null keep _skip')
    assert.equal(unparse(compile(removedIdKeepSkip)), removedIdKeepSkip)

    const clearedSkip = unparse(readWithSkip, { 2: { _skip: false } })
    assert.ok(!clearedSkip.includes('_skip:'), clearedSkip)
    assertSurfaceOrder(clearedSkip, 'read(', ['/* lid */', '_id: "old"', '/* s */', 'surface: o1', '/* sk */', '/* end */'], ['/* lid */', '/* s */', '/* sk */', '/* end */'], 'read _skip:false control')
    assert.equal(unparse(compile(clearedSkip)), clearedSkip)

    const read3dWithSkip = compile(`search synth
scene(mesh("box")).write3d(vol0, geo0)
read3d(/* t */ vol0, /* g */ geo0, /* lid */ _id: "old", /* sk */ _skip: true /* end */).write(o0)
render(o0)`)
    assert.deepEqual(read3dWithSkip.diagnostics, [])
    const removed3dBoth = unparse(read3dWithSkip, { 2: { _id: null, _skip: false } })
    assert.ok(!removed3dBoth.includes('_id:') && !removed3dBoth.includes('_skip:'), removed3dBoth)
    assertSurfaceOrder(removed3dBoth, 'read3d(', ['/* t */', 'vol0', '/* g */', 'geo0', '/* lid */', '/* sk */', '/* end */'], ['/* t */', '/* g */', '/* lid */', '/* sk */', '/* end */'], 'read3d _id:null _skip:false')
    assert.equal(unparse(compile(removed3dBoth)), removed3dBoth)
})
