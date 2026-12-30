import assert from 'node:assert/strict'
import test from 'node:test'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function program(chain) {
    const result = compile(`search synth
${chain}
scene(mesh("box")).write(/* display */ o2)
render(o2)`)
    assert.deepEqual(result.diagnostics, [])
    return result
}

for (const [input, chain] of [
    ['2D', `read(
  // input
  _id: "src",
  /* from */
  surface: o0
  // read end
)
  .write(
    // target
    o1,
    /* output */
    _id: "dest"
    // write end
  )`],
    ['3D', `read3d(
  // volume
  vol0,
  // geometry
  geo0
)
  .write3d(
    /* volume */
    vol1,
    /* geometry */
    geo1,
    // identity
    _id: "copy"
  )`]
]) {
    test(`a saved scene keeps ${input} input and output comments with their arguments`, () => {
        const initial = program(chain)
        const saved = unparse(initial)
        assert.ok(saved.includes(chain), saved)
        assert.ok(saved.includes('.write(\n    /* display */\n    o2\n  )'), saved)
        const reopened = compile(saved)
        assert.deepEqual(reopened.diagnostics, [])
        assert.deepEqual(reopened.plans[0].chain, initial.plans[0].chain)
        assert.deepEqual(compileScene(reopened), compileScene(initial))
        assert.equal(unparse(reopened), saved)
    })
}

test('annotated calls use the edited surface and current id and skip overrides', () => {
    const initial = program('read(/* from */ o0, /* id */ _id: "src").write(/* to */ o1, _id: "dest")')
    const [read, write] = initial.plans[0].chain
    read.args.tex.name = 'o3'
    write.args.tex.name = 'o4'
    const saved = unparse(initial, { 0: { _id: 'changed', _skip: true }, 1: { _id: null } })
    assert.ok(saved.includes('/* id */\n  _id: "changed",\n  /* from */\n  surface: o3,\n  _skip: true'), saved)
    assert.ok(saved.includes('.write(\n    /* to */\n    o4\n  )'), saved)
    const reopened = compile(saved)
    assert.deepEqual(reopened.diagnostics, [])
    assert.equal(unparse(reopened), saved)
})

test('surface calls without comments stay compact and source metadata stays private', () => {
    const chain = 'read3d(vol0, geo0)\n  .write3d(vol1, geo1, _id: "copy")'
    const initial = program(chain)
    const saved = unparse(initial)
    assert.ok(saved.includes(chain), saved)
    const plain = JSON.parse(JSON.stringify(initial.plans[0]))
    assert.ok(plain.chain.every(step => !Object.hasOwn(step, 'source')))
    assert.equal(unparse({ ...initial, plans: [plain, initial.plans[1]] }), saved)
})
