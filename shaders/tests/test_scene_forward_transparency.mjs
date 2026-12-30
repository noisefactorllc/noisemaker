import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { presentShader } from '../src/rendering/post-shaders.js'
import { buildForwardMeshShaders, forwardBlendState } from '../src/rendering/forward-shaders.js'
import { GBufferConfig } from '../src/rendering/gbuffer.js'
import { WebGPUBackend } from '../src/runtime/backends/webgpu.js'

const backend = Object.create(WebGPUBackend.prototype)
const gbuffer = new GBufferConfig(64, 64)
const flags = [false, true]

test('forward and presentation shaders ignore option properties on buffer views', () => {
    for (const options of [runInNewContext('new Uint8Array(4)'), new DataView(new ArrayBuffer(4))]) {
        for (const key of ['instanced', 'hasSurface', 'hasFog', 'blendMode', 'linearize']) {
            Object.defineProperty(options, key, { get() { throw new Error('unexpected ' + key) } })
        }
        assert.deepEqual(buildForwardMeshShaders(options), buildForwardMeshShaders())
        for (const language of ['glsl', 'wgsl']) {
            assert.equal(presentShader(language, options), presentShader(language))
        }
    }
})

test('forward shader options ignore inherited material bindings and blending', () => {
    const inherited = Object.create({ instanced: true, hasSurface: true, hasFog: true, blendMode: 'add' })
    const defaults = buildForwardMeshShaders()
    assert.deepEqual(buildForwardMeshShaders(inherited), defaults)
    assert.deepEqual(buildForwardMeshShaders({ blendMode: undefined }), defaults)
    assert.deepEqual(buildForwardMeshShaders(null), defaults)
})

test('forward blending preserves opaque destination alpha on both backends', () => {
    for (const mode of ['alpha', 'add']) {
        const blend = forwardBlendState(mode)
        assert.deepEqual(blend, ['ONE', mode === 'alpha' ? 'ONE_MINUS_SRC_ALPHA' : 'ONE'])
        const factor = {
            srcFactor: 'one', dstFactor: mode === 'alpha' ? 'one-minus-src-alpha' : 'one', operation: 'add'
        }
        assert.deepEqual(backend.resolveBlendState(blend), { color: factor, alpha: factor })
    }
    assert.throws(() => forwardBlendState('multiply'), /blend/i)
    assert.throws(() => buildForwardMeshShaders({ blendMode: 'opaque' }), /blend/i)
})

function checkBindings({ glsl, wgsl }, { instanced, hasSurface, hasFog }) {
    const sources = [wgsl.vertexWGSL, wgsl.fragment]
    const fragmentBindings = backend.parseShaderBindings(wgsl.fragment)
    const bindings = [...backend.parseShaderBindings(wgsl.vertexWGSL), ...fragmentBindings]
    const names = ['uniforms', 'u_positions', 'u_normals', 'u_uvs']
    if (instanced) names.push('u_instanceData')
    names.push('material', 'u_depth')
    if (hasSurface) names.push('u_albedoTexture', 'u_sampler')
    assert.deepEqual(bindings.map(b => [b.group, b.binding, b.name]), names.map((name, i) => [0, i, name]))
    const uniforms = ['u_opacity']
    if (!instanced) uniforms.push('u_baseColor')
    if (hasSurface) {
        uniforms.push('u_extendedColor')
        if (!instanced) uniforms.push('u_uvScale', 'u_uvOffset')
    }
    if (hasFog) uniforms.push('u_viewMatrix', 'u_fogMode', 'u_fogDistanceMode', 'u_fogColor',
        'u_fogNear', 'u_fogFar', 'u_fogDensity')
    const program = { _wgslSources: sources, _bindingLayoutCache: new Map() }
    const material = bindings.find(b => b.name === 'material')
    const layout = backend.getBindingStructLayout(program, material.typeDecl)
    assert.deepEqual(layout.entries.map(e => e.name).sort(), uniforms.sort())
    const data = backend.packBindingStruct(layout, { u_opacity: 0.375 })
    const offset = layout.entries.find(e => e.name === 'u_opacity').offset
    assert.equal(new DataView(data.buffer).getFloat32(offset, true), 0.375)
    const declared = [...glsl.fragment.matchAll(/^uniform (?:highp )?\w+ (u_\w+);/gm)].map(m => m[1])
    const textures = fragmentBindings.filter(b => b.type === 'texture').map(b => b.name)
    assert.deepEqual(declared.sort(), [...uniforms, ...textures].sort())
    const varyings = source => source.split('\n').filter(line => line.includes('@location(') && line.includes(' v_'))
    assert.deepEqual(varyings(wgsl.fragment), varyings(wgsl.vertexWGSL))
    for (const [, qualifier, type, name] of glsl.fragment.matchAll(/^(flat )?in (\w+) (v_\w+);/gm)) {
        assert.ok(glsl.vertex.includes((qualifier || '') + 'out ' + type + ' ' + name + ';'))
    }
}

function checkFragment(source, { instanced, hasSurface, hasFog, blendMode }, wgsl) {
    const coord = wgsl ? 'fragCoord' : 'gl_FragCoord'
    if (wgsl) assert.ok(source.includes('let depthRow = i32(textureDimensions(u_depth).y) - 1 - i32(fragCoord.y);'))
    const read = wgsl ? 'textureLoad(u_depth, vec2i(i32(fragCoord.x), depthRow), 0).r'
        : 'texelFetch(u_depth, ivec2(gl_FragCoord.xy), 0).r'
    assert.ok(source.includes(read))
    assert.ok(source.includes('opaqueDepth > 0.0 && opaqueDepth <= ' + coord + '.z'))
    assert.match(source, /if \(opaqueDepth[^)]+\)\s*\{\s*discard;\s*\}/)
    assert.doesNotMatch(source, /gl_FragDepth|frag_depth|texture(?:Sample\w*)?\(u_depth|u_probeCapture/)
    assert.ok(source.includes(instanced ? 'v_colorEmission.rgb' : 'u_baseColor.rgb'))
    assert.equal(source.includes('u_albedoTexture'), hasSurface)
    assert.equal(source.includes('u_fogMode'), hasFog)
    if (hasSurface) {
        assert.ok(source.includes(instanced ? 'v_uvTransform.xy' : 'u_uvScale'))
        assert.ok(source.includes(instanced ? 'v_uvTransform.zw' : 'u_uvOffset'))
        assert.match(source, /fract\((?:input\.)?v_texCoord \* /)
        assert.match(source, /nmSceneLinear\(pixel\)/)
        assert.match(source, wgsl ? /textureSampleLevel\(u_albedoTexture/ : /textureLod\(u_albedoTexture/)
    }
    if (hasFog) {
        assert.match(source, /length\(viewPos\)/)
        assert.match(source, /max\(-viewPos.z, 0.0\)/)
        assert.match(source, /abs\(viewPos.z\)/)
        assert.match(source, /u_fogFar - (?:material\.)?u_fogNear/)
        assert.match(source, /exp\(-f\)/)
        assert.match(source, /exp\(-\(f \* f\)\)/)
        assert.match(source, /mix\(rgb, (?:material\.)?u_fogColor, fogWeight\)/)
    }
    assert.match(source, /clamp\((?:material\.)?u_opacity, 0.0, 1.0\)/)
    const alpha = blendMode === 'alpha' ? 'opacity' : '0.0'
    assert.ok(source.includes((wgsl ? 'vec4f' : 'vec4') + '(rgb * opacity, ' + alpha + ')'))
}

for (const instanced of flags) for (const hasSurface of flags) for (const hasFog of flags) {
    for (const blendMode of ['alpha', 'add']) {
        const options = { instanced, hasSurface, hasFog, blendMode }
        test('forward mesh ' + JSON.stringify(options), () => {
            const shaders = buildForwardMeshShaders(options)
            const { glsl, wgsl } = shaders
            const getVertex = instanced ? 'getInstancedMeshVertexShader' : 'getMeshVertexShader'
            assert.equal(glsl.vertex, gbuffer[getVertex]('glsl'))
            const bottomUp = gbuffer[getVertex]('wgsl')
            const flip = '  output.position.y = -output.position.y;\n'
            assert.ok(bottomUp.includes(flip))
            assert.equal(wgsl.vertexWGSL, bottomUp.replace(flip, ''))
            assert.ok(wgsl.vertexWGSL.includes('output.position.z = (output.position.z + output.position.w) * 0.5;'))
            assert.equal(wgsl.perBindingUniforms, true)
            assert.equal(shaders.depthWrite, false)
            assert.deepEqual(shaders.blend, forwardBlendState(blendMode))
            assert.match(glsl.fragment, /^#version 300 es/)
            assert.match(wgsl.fragment, /@fragment\s+fn fs_main/)
            checkBindings(shaders, options)
            checkFragment(glsl.fragment, options, false)
            checkFragment(wgsl.fragment, options, true)
        })
    }
}
