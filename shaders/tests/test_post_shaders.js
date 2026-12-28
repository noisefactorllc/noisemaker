import assert from 'assert'
import { decodeSrgb, DECODE_EDGE, GAMMA, LINEAR_SLOPE, OFFSET, SCALE } from '../src/runtime/display-p3-conversion.js'
import { presentShader, tonemapPresentShader } from '../src/rendering/post-shaders.js'

// Straight RGB can overflow the power curve before premultiplication.
for (const language of ['glsl', 'wgsl']) {
  const source = presentShader(language, { linearize: true })
  const scene = source.slice(source.indexOf('nmSceneLinear('))
  assert.match(scene, /if \(peak > 1\.0e14 \* coverage\)/)
  assert.match(scene, /log2\(coverage\)/)
  assert.match(scene, /exp2\(min\(exponent,/)
  assert.match(scene, /sign\(pixel\.rgb\)/)
  assert.match(scene, /nmDecodeSrgb\(pixel\.rgb \/ coverage\) \* coverage/)
}

{
  const f = Math.fround
  const coverage = f(1e-20)
  assert.equal(f(decodeSrgb(1 / coverage)), Infinity)
  for (const c of [1, -0.5, 0, 1e-22, 1e-18, 1e6]) {
    const magnitude = Math.abs(f(c))
    const base = f(f(magnitude + f(OFFSET * coverage)) / SCALE)
    const exponent = f(f(GAMMA * f(Math.log2(Math.max(base, 1.17549435e-38)))) + f((1 - GAMMA) * f(Math.log2(coverage))))
    const result = magnitude <= DECODE_EDGE * coverage
      ? f(c / LINEAR_SLOPE)
      : Math.sign(c) * f(2 ** Math.min(exponent, f(127.99999)))
    assert.ok(Number.isFinite(result))
    const expected = decodeSrgb(c / coverage) * coverage
    if (Number.isFinite(f(expected))) assert.ok(Math.abs(result - expected) <= Math.abs(expected) * 1e-5)
    else assert.ok(result > 3.4e38)
  }
}

// Present shader (GLSL)
{
  const src = presentShader('glsl')
  assert.ok(src.includes('u_texture'), 'has texture uniform')
  assert.ok(src.includes('fragColor'), 'writes fragColor')
}

// Present shader (WGSL)
{
  const src = presentShader('wgsl')
  assert.ok(src.includes('@fragment'), 'has @fragment entry point')
  assert.ok(src.includes('textureSample'), 'uses textureSample')
}

// Tonemap present shader (GLSL)
{
  const src = tonemapPresentShader('glsl')
  assert.ok(src.includes('u_texture'), 'has texture uniform')
  assert.ok(src.includes('1.0'), 'has Reinhard constant')
  assert.ok(src.includes('2.2'), 'has gamma constant')
  assert.ok(src.includes('max(hdr, vec3(0.0))'), 'GLSL clamps negative HDR before Reinhard pow')
  assert.ok(src.includes('nmEncodeSrgb(hdr)'), 'GLSL extended color path keeps signed hdr')
}

// Tonemap present shader (WGSL)
{
  const src = tonemapPresentShader('wgsl')
  assert.ok(src.includes('@fragment'), 'has @fragment entry point')
  assert.ok(src.includes('2.2'), 'has gamma constant')
  assert.ok(src.includes('max(hdr, vec3f(0.0))'), 'WGSL clamps negative HDR before Reinhard pow')
  assert.ok(src.includes('nmEncodeSrgb(hdr)'), 'WGSL extended color path keeps signed hdr')
}

// Null options fall back to default non-linearized present shader
{
  assert.strictEqual(presentShader('glsl', null), presentShader('glsl'))
  assert.strictEqual(presentShader('wgsl', null), presentShader('wgsl'))
}

// GAP-807: inherited linearize option must be ignored
{
  assert.strictEqual(presentShader('glsl', Object.create({ linearize: true })), presentShader('glsl'))
  assert.strictEqual(presentShader('wgsl', Object.create({ linearize: true })), presentShader('wgsl'))
  assert.notStrictEqual(presentShader('wgsl', { linearize: true }), presentShader('wgsl'))
  assert.strictEqual(presentShader('wgsl', Object.assign(Object.create({ linearize: true }), { linearize: undefined })), presentShader('wgsl'))
}

console.log('Post shader tests passed')
