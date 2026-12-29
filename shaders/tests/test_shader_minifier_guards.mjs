import test from 'node:test'
import assert from 'node:assert/strict'
import { minifyShader } from '../../scripts/shader-minifier.js'

test('GLSL ES block comments close at the first terminator', () => {
    const src = '#version 300 es\nfloat /* example /* marker */ x = 1.;'
    assert.equal(minifyShader(src), minifyShader('#version 300 es\nfloat x = 1.;'))
})

test('WGSL keeps keyword boundaries around Unicode identifiers', () => {
    for (const name of ['π', '𝛂', 'π2', 'a\u0301']) {
        const source = `fn area() -> f32 { let ${name} = 3.14; return ${name}; }`
        const output = minifyShader(source, 'wgsl')
        assert.ok(output.includes(`let ${name}=`))
        assert.ok(output.includes(`return ${name};`))
        assert.equal(minifyShader(output, 'wgsl'), output)
    }
})

test('minifier removes nested WGSL blocks and keeps neighboring tokens separate', () => {
    for (const ending of ['\n', '\r', '\r\n']) {
        const src = ['let/* start /* nested */ hidden */value = 2u;', '// /*', 'let n = value;'].join(ending)
        assert.equal(minifyShader(src), minifyShader('let value = 2u; let n = value;'))
    }
})

test('minifyShader keeps code and directives after lone carriage returns', () => {
    const fragment = '@fragment fn draw() -> @location(0) vec4f { return vec4f(1.); }'
    const expected = minifyShader(fragment)
    assert.match(expected, /@fragment fn draw/)
    for (const end of ['\r', '\r\n', '\n']) {
        assert.equal(minifyShader('// header' + end + fragment), expected)
    }
    const lines = ['float x; /* first', 'second */ #define F(x) \\', '    (x + 1.)', 'float y = F(x);']
    assert.equal(minifyShader(lines.join('\r')), minifyShader(lines.join('\n')))
    assert.equal(minifyShader('float x;\r#define X 2\rfloat y = X;'), 'float x;\n#define X 2\nfloat y=X;\n')
    assert.equal(minifyShader('"a\rb"\r// end'), '"a\rb"\n')
})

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
