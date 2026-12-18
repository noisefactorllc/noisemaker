import test from 'node:test'
import assert from 'node:assert/strict'
import { minifyShader } from '../../scripts/shader-minifier.js'

test('minifyShader preserves WGSL i and h numeric literal suffixes without inserting spaces', () => {
    const out = minifyShader('let a = 1i + 0x10i; let b = 0.5h + 2.0f + 3u;')
    assert.ok(out.includes('1i+0x10i'), out)
    assert.equal(out.includes('1 i'), false)
    assert.ok(out.includes('0.5h+2.0f+3u'), out)
    assert.equal(out.includes('0.5 h'), false)
})

test('minifyShader preserves WGSL hexadecimal floating-point literals intact', () => {
    const out = minifyShader('let x = 0x1.8p+2 + 0x1p-4 + 0x1.fp0h;')
    assert.ok(out.includes('0x1.8p+2+0x1p-4+0x1.fp0h'), out)
    assert.equal(out.includes('0x1 .8'), false)
    assert.equal(out.includes('0x1 p-4'), false)
})

test('minifyShader preserves whitespace after nested WGSL generic closings before identifiers', () => {
    const out = minifyShader('fn test(a: ptr<function, vec4<f32>> value) {}')
    assert.ok(out.includes('vec4<f32>> value'), out)
    assert.equal(out.includes('>>value'), false)
})
