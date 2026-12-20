import assert from 'node:assert/strict'
import test from 'node:test'
import { unparse } from '../shaders/src/lang/unparser.js'

function withProto(proto) {
  return Object.create(proto)
}

function sceneProgram(sceneAst) {
  return {
    plans: [{
      chain: [{
        op: 'scene',
        scene: true,
        from: null,
        args: { _ast: sceneAst },
        rawKwargs: {},
      }],
      write: 'o0',
    }],
    render: 'o0',
  }
}

test('unparse scene AST ignores inherited node fields and _varRef', () => {
  const inheritedCall = withProto({
    type: 'Call',
    name: 'scene',
    args: [],
    kwargs: {},
  })
  assert.throws(
    () => unparse(sceneProgram(inheritedCall)),
    /no scene emitter for AST node type 'undefined'/,
  )

  const inheritedVarRef = withProto({ _varRef: 'shadowed' })
  inheritedVarRef.type = 'Number'
  inheritedVarRef.value = 3
  const sceneWithVarRef = {
    type: 'Call',
    name: 'scene',
    args: [],
    kwargs: { intensity: inheritedVarRef },
  }
  assert.equal(
    unparse(sceneProgram(sceneWithVarRef)).includes('shadowed'),
    false,
  )
  assert.equal(
    unparse(sceneProgram(sceneWithVarRef)).includes('intensity: 3'),
    true,
  )

  const inheritedOsc = withProto({
    type: 'Oscillator',
    oscType: 'sine',
    min: { type: 'Number', value: 0 },
    max: { type: 'Number', value: 1 },
    speed: { type: 'Number', value: 2 },
  })
  inheritedOsc.type = 'Oscillator'
  inheritedOsc.speed = { type: 'Number', value: 5 }
  const sceneWithOsc = {
    type: 'Call',
    name: 'scene',
    args: [],
    kwargs: { intensity: inheritedOsc },
  }
  const out = unparse(sceneProgram(sceneWithOsc))
  assert.equal(out.includes('speed: 5'), true)
  assert.equal(out.includes('min:'), false)
  assert.equal(out.includes('max:'), false)
  assert.equal(out.includes('type:'), false)
})

test('unparse scene AST ignores inherited comments and kwargs projection', () => {
  const inheritedCommentNode = withProto({
    commentsBefore: ['// leaked before'],
    commentsAtEnd: ['// leaked end'],
    leadingComments: ['// leaked leading'],
  })
  inheritedCommentNode.type = 'Number'
  inheritedCommentNode.value = 7
  const scene = {
    type: 'Call',
    name: 'scene',
    args: [],
    kwargs: { value: inheritedCommentNode },
  }
  const out = unparse(sceneProgram(scene))
  assert.equal(out.includes('leaked'), false)
  assert.equal(out.includes('value: 7'), true)
})

test('unparse scene AST ignores inherited Call args, kwargs, ArrayLiteral elements, and Object properties', () => {
  const inheritedArgs = withProto({
    type: 'Call',
    name: 'light',
    args: [{ type: 'Number', value: 99 }],
    kwargs: { power: { type: 'Number', value: 42 } },
  })
  inheritedArgs.type = 'Call'
  inheritedArgs.name = 'light'
  const out = unparse(sceneProgram({
    type: 'Call',
    name: 'scene',
    args: [inheritedArgs],
    kwargs: {},
  }))
  assert.equal(out.includes('99'), false)
  assert.equal(out.includes('42'), false)
  assert.equal(out.includes('light()'), true)
})
