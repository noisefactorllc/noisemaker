import assert from 'assert'
import { presentShader, tonemapPresentShader } from '../src/rendering/post-shaders.js'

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
