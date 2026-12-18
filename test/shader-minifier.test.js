import assert from 'node:assert/strict'
import { test } from 'node:test'
import { minifyShader } from '../scripts/shader-minifier.js'

test('minifyShader separates tokens across inline block comments', () => {
  const out = minifyShader('float/*c*/x = 1.0;')
  assert.match(out, /\bfloat x=1\.0;/)
  assert.equal(out.includes('floatx'), false)
})

test('minifyShader preserves multiline backslash-continued #define directives intact', () => {
  const src = '#define FOO(x) \\\n  { float y = (x); \\\n    return y; }\nvoid main() {}\n'
  const out = minifyShader(src)
  assert.ok(out.startsWith('#define FOO(x) \\\n  { float y = (x); \\\n    return y; }\n'))
})

test('minifyShader prevents adjacent operators from fusing into multi-char operators or comments', () => {
  const minus = minifyShader('float z = a - -b;')
  assert.equal(minus.includes('a--b'), false)
  assert.ok(minus.includes('a- -b'))

  const plus = minifyShader('float z = a + +b;')
  assert.equal(plus.includes('a++b'), false)
  assert.ok(plus.includes('a+ +b'))

  const divStar = minifyShader('float z = a / *p;')
  assert.equal(divStar.includes('/*'), false)
  assert.ok(divStar.includes('a/ *p'))
})

test('minifyShader throws TypeError on non-string input', () => {
  assert.throws(() => minifyShader(null), /minifyShader requires a string/)
  assert.throws(() => minifyShader(123), TypeError)
})
