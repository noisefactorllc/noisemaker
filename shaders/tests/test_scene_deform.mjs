import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDeformVertexShader, deformProgram, deformVertex } from '../src/rendering/deform-shaders.js'
import { latticeOffset, snoise } from '../src/scene/signal-noise.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

const modes = ['twist', 'bend', 'taper', 'wave', 'noise', 'heightMap']
const point = [0.125, -0.25, 0.375]
const up = [0, 1, 0]
const x = [1, 0, 0]
const z = [0, 0, 1]
const backend = Object.create(WebGPUBackend.prototype)

function near(actual, expected, epsilon = 2e-6) {
  assert.equal(actual.length, expected.length)
  actual.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) < epsilon, actual + ' vs ' + expected))
}
const unit = v => v.map(c => c / Math.hypot(...v))

test('deformation program names use one mode read to select the noise seed', () => {
  for (const seed of [7, 8]) {
    let reads = 0
    const deform = {
      get mode() { return ++reads === 1 ? 'noise' : 'wave' },
      seed,
    }
    assert.equal(deformProgram('mesh', deform), 'mesh_deform_noise_' + seed)
    assert.equal(reads, 1)
  }
  const wave = { mode: 'wave', get seed() { return assert.fail('wave has no seed') } }
  assert.equal(deformProgram('mesh', wave), 'mesh_deform_wave')
  assert.equal(deformProgram('mesh', null), 'mesh')
})

for (const mode of modes) {
  test(mode + ' at zero strength is identity without field reads', () => {
    const result = deformVertex(mode, point, up, { strength: 0 })
    near(result.position, point)
    near(result.normal, up)
  })

  test(mode + ' reconstructs the normal to the transformed tangent plane', () => {
    const options = { strength: 0.4, frequency: 1.5, phase: 0.7, seed: 39, heightMap: (u, v) => u * v }
    const normal = unit([1, 1, 1])
    const { normal: n } = deformVertex(mode, point, normal, options)
    assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-6)
    for (const t of [[1, -1, 0], [0, -1, 1]]) {
      const at = h => deformVertex(mode, point.map((v, i) => v + h * t[i]), normal, options).position
      const a = at(-0.001), b = at(0.001)
      const dot = n.reduce((sum, v, i) => sum + v * (b[i] - a[i]) / 0.002, 0)
      assert.ok(Math.abs(dot) < 0.003, 'orthogonality error ' + dot)
    }
  })

  for (const instanced of [false, true]) {
    test(mode + (instanced ? ' instanced' : '') + ' vertex interfaces match', () => {
      const options = { instanced, seed: 0xffffffff }
      const glsl = buildDeformVertexShader('glsl', mode, options)
      const wgsl = buildDeformVertexShader('wgsl', mode, options)
      assert.match(glsl, /^#version 300 es/)
      assert.match(glsl, /gl_Position = u_projectionMatrix \* u_viewMatrix \* worldPos;/)
      assert.match(wgsl, /@vertex\s+fn vs_main\(/)
      assert.match(wgsl, /output.position.z = \(output.position.z \+ output.position.w\) \* 0.5;/)
      const bindings = backend.parseShaderBindings(wgsl)
      const layout = backend.getBindingStructLayout({ _wgslSources: [wgsl], _bindingLayoutCache: new Map() },
        bindings.find(b => b.name === 'uniforms').typeDecl)
      const params = layout.entries.map(e => e.name).filter(name => name.startsWith('u_deform'))
      assert.deepEqual([...glsl.matchAll(/uniform float (u_deform\w+);/g)].map(m => m[1]), params)
      assert.ok(params.includes('u_deformStrength'))
      assert.equal(new Set(bindings.map(b => b.binding)).size, bindings.length)
      assert.equal(bindings.some(b => b.name === 'u_instanceData'), instanced)
      assert.equal(bindings.some(b => b.name === 'u_deformHeight'), mode === 'heightMap')
      for (const src of [glsl, wgsl]) {
        const plain = src.replace(/\/\/.*$/gm, '')
        assert.doesNotMatch(plain, /#include|\b(?:undefined|NaN|Infinity)\b|\b(?:dFdx|dFdy|dpdx|dpdy)\b/)
        const stack = []
        for (const char of plain) {
          if ('([{'.includes(char)) stack.push(char)
          if (')]}'.includes(char)) assert.equal(stack.pop(), '([{'[')]}'.indexOf(char)])
        }
        assert.equal(stack.length, 0)
        const declared = new Set([...plain.matchAll(/(?:fn|float|uint|vec[234]|[iu]vec[234]|Deformed)\s+(nm_\w+)\(/g)].map(m => m[1]))
        for (const [, name] of plain.matchAll(/(nm_\w+)\(/g)) assert.ok(declared.has(name), name)
        assert.ok(plain.indexOf('nm_deform(') < plain.indexOf('worldPos ='))
        assert.match(plain, /deformed\.position/)
        assert.match(plain, /deformed\.normal/)
        assert.equal(plain.includes('nm_snoise('), mode === 'noise')
        assert.equal(plain.includes('u_deformHeight'), mode === 'heightMap')
        for (const [, name] of plain.matchAll(/\b(u_deform\w+)\b/g)) {
          assert.ok(params.includes(name) || bindings.some(b => b.name === name), name)
        }
        if (mode === 'heightMap') assert.match(plain, /texture(?:SampleLevel|Lod)\(u_deformHeight,/)
      }
    })
  }
}

test('twist, bend, taper and wave match known positions and slopes', () => {
  const quarter = Math.PI / 2
  const twist = deformVertex('twist', [1, 1, 0], z, { strength: quarter })
  near(twist.position, [0, 1, -1])
  near(twist.normal, unit([1, quarter, 0]))
  const bend = deformVertex('bend', [0, quarter, 0], x, { strength: 1 })
  near(bend.position, [1, 1, 0])
  near(bend.normal, [0, -1, 0])
  const taper = deformVertex('taper', [1, 2, 0], x, { strength: 0.5 })
  near(taper.position, [2, 2, 0])
  near(taper.normal, unit([1, -0.5, 0]))
  const wave = deformVertex('wave', [0, 1, 0], up, { strength: 2, frequency: 3 })
  near(wave.position, up)
  near(wave.normal, unit([-6, 1, 0]))
})

test('wave height and normal use the shader float32 angle', () => {
  const at = phase => deformVertex('wave', [2 ** 25, 0, 0], up, { strength: 1, frequency: 1, phase })
  assert.deepEqual(at(1), at(0))
  assert.notDeepEqual(at(4), at(0))
})

test('noise uses the signal lattice and height maps sample rest-space XZ', () => {
  for (const seed of [0, 39, 0xffffffff]) {
    const result = deformVertex('noise', point, up, { strength: 0.5, frequency: 2, seed })
    assert.equal(result.position[1], Math.fround(point[1] + 0.5 * snoise(...point.map(v => v * 2), seed)))
    const offsets = latticeOffset(seed).map(v => v + 'u').join(', ')
    for (const lang of ['glsl', 'wgsl']) {
      assert.ok(buildDeformVertexShader(lang, 'noise', { seed }).includes(offsets))
    }
  }
  const heightMap = (u, v) => u + 2 * v
  const height = deformVertex('heightMap', [0, 0, 0], up, { heightMap, strength: 2 })
  near(height.position, [0, 3, 0])
  near(height.normal, unit([-2, 1, -4]))
})

test('deformation ignores vector components on the array prototype', () => {
  const sparse = Object.setPrototypeOf(Array(3), x)
  assert.throws(() => deformVertex('twist', sparse, up), RangeError)
  near(deformVertex('twist', point, sparse).normal, up)
  near(deformVertex('taper', [2, -1, 3], [1, 0, 0, NaN], { strength: 1 }).normal, x)
})

test('deformation reads only own options for vertex transforms and code generation', () => {
  const inherited = Object.create({ instanced: true, seed: -1, shadows: true, topDown: true, strength: 1 })
  for (const lang of ['glsl', 'wgsl']) {
    assert.equal(buildDeformVertexShader(lang, 'noise', inherited), buildDeformVertexShader(lang, 'noise'))
  }
  near(deformVertex('noise', point, up, inherited).position, point)
})

test('singular transforms retain a unit fallback and invalid modes fail explicitly', () => {
  const zero = [0, 0, 0]
  near(deformVertex('taper', [2, -1, 3], x, { strength: 1 }).normal, x)
  near(deformVertex('bend', [1, 0, 0], zero, { strength: 1 }).normal, up)
  near(deformVertex('wave', zero, zero).normal, up)
  assert.throws(() => deformVertex('other', point, up), RangeError)
  assert.throws(() => buildDeformVertexShader('wgsl', 'other'), RangeError)
  assert.throws(() => buildDeformVertexShader('other', 'noise'), RangeError)
  assert.throws(() => buildDeformVertexShader('glsl', 'noise', { seed: -1 }), RangeError)
  assert.throws(() => deformVertex('bend', [0, Infinity, 0], up), RangeError)
})
