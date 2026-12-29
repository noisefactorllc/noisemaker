// shaders/tests/test_camera_contract.js
//
// The camera contract (shaders/src/scene/camera-contract.js): the world, angle
// and image conventions, the program camera's fields, defaults, ranges and
// rules, the projection matrices for each backend, and renderer.camera.
//
// Run: node shaders/tests/test_camera_contract.js
import assert from 'node:assert/strict'
import { mat4 } from '../src/scene/linalg.js'
import { composeTransform, perspectiveMatrix } from '../src/scene/math.js'
import { CameraNode } from '../src/scene/camera.js'
import { compile } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'
import { CanvasRenderer } from '../src/renderer/canvas.js'
import * as publicEntry from '../src/index.js'
import {
    ANGLES,
    CAMERA_FIELDS,
    IMAGE,
    IMAGE_COORD_GLSL,
    IMAGE_COORD_WGSL,
    ProgramCamera,
    VERTEX_CLIP_GLSL,
    VERTEX_CLIP_WGSL,
    WORLD,
    clearProgramCameraWrites,
    commitProgramCamera,
    defaultProgramCamera,
    injectVertexClipGLSL,
    injectVertexClipWGSL,
    programCameraState,
    programCameraWrites,
    projectionMatrix,
    validateProgramCamera,
    viewMatrix
} from '../src/scene/camera-contract.js'
import { DEFAULT_VERTEX_SHADER, DEFAULT_VERTEX_SHADER_WGSL } from '../src/runtime/default-shaders.js'

let checks = 0
function check(name, fn) {
    fn()
    checks++
    console.log(`PASS: ${name}`)
}

function approx(actual, expected, label, eps = 1e-5) {
    assert.ok(Math.abs(actual - expected) <= eps, `${label}: ${actual} != ${expected}`)
}

/** Clip coordinates of a world point through projection * view. */
function clip(projection, view, point) {
    const pv = mat4.multiply(new Float32Array(16), projection, view)
    const [x, y, z] = point
    return [0, 1, 2, 3].map(row => pv[row] * x + pv[4 + row] * y + pv[8 + row] * z + pv[12 + row])
}
const ndc = c => [c[0] / c[3], c[1] / c[3], c[2] / c[3]]

function matrices(camera, size, options) {
    return {
        view: viewMatrix(new Float32Array(16), camera),
        projection: projectionMatrix(new Float32Array(16), camera, { width: size[0], height: size[1] }, options)
    }
}

/** Rotation matrix about one axis, right-hand positive, column-major. */
function axisRotation(axis, degrees) {
    const r = degrees * Math.PI / 180
    const c = Math.cos(r), s = Math.sin(r)
    if (axis === 'x') return Float32Array.from([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1])
    if (axis === 'y') return Float32Array.from([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1])
    return Float32Array.from([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
}
const apply = (m, v) => [0, 1, 2].map(row => m[row] * v[0] + m[4 + row] * v[1] + m[8 + row] * v[2])

const SIZES = [[1024, 1024], [1920, 1080]]
const TAN30 = Math.tan(Math.PI / 6)

// ---------------------------------------------------------------------------
// Conventions
// ---------------------------------------------------------------------------

check('the world is right-handed: +X right, +Y up, +Z toward the viewer', () => {
    assert.equal(WORLD.handedness, 'right')
    const [a, b] = [WORLD.right, WORLD.up]
    assert.deepEqual([a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
        [...WORLD.towardViewer], 'right x up is toward the viewer')
    const camera = defaultProgramCamera()
    for (const size of SIZES) {
        const { view, projection } = matrices(camera, size)
        assert.ok(ndc(clip(projection, view, [1, 0, 0]))[0] > 0, '+X is to the right of the image')
        assert.ok(ndc(clip(projection, view, [0, 1, 0]))[1] > 0, '+Y is toward the image top')
        const eyeDepth = p => -(view[2] * p[0] + view[6] * p[1] + view[10] * p[2] + view[14])
        assert.ok(eyeDepth([0, 0, 1]) < eyeDepth([0, 0, 0]), '+Z comes toward the viewer of the default camera')
    }
    assert.deepEqual([...WORLD.unitVolume], [-1, 1])
})

check('seen from above, the image top is -Z', () => {
    const camera = { ...defaultProgramCamera(), pos: [0, 10, 0] }
    assert.deepEqual([...WORLD.topSeenFromAbove], [0, 0, -1])
    for (const size of SIZES) {
        const { view, projection } = matrices(camera, size)
        assert.ok(ndc(clip(projection, view, [0, 0, -1]))[1] > 0, '-Z is toward the image top')
        assert.ok(ndc(clip(projection, view, [1, 0, 0]))[0] > 0, '+X stays to the right')
    }
})

check('angles are degrees, right-hand positive, turned X, then Y, then Z', () => {
    assert.equal(ANGLES.unit, 'degrees')
    assert.equal(ANGLES.positive, 'right-hand')
    assert.deepEqual([...ANGLES.eulerOrder], ['x', 'y', 'z'])
    const turn = (rotation, v) => apply(composeTransform([0, 0, 0], rotation, [1, 1, 1]), v)
    const near = (a, b, label) => a.forEach((value, i) => approx(value, b[i], label))
    near(turn([90, 0, 0], [0, 1, 0]), [0, 0, 1], '+90 about X takes +Y to +Z')
    near(turn([0, 90, 0], [0, 0, 1]), [1, 0, 0], '+90 about Y takes +Z to +X')
    near(turn([0, 0, 90], [1, 0, 0]), [0, 1, 0], '+90 about Z takes +X to +Y')
    const [x, y, z] = [30, 45, 60]
    const expected = mat4.multiply(new Float32Array(16), axisRotation('z', z),
        mat4.multiply(new Float32Array(16), axisRotation('y', y), axisRotation('x', x)))
    const actual = composeTransform([0, 0, 0], [x, y, z], [1, 1, 1])
    for (let i = 0; i < 16; i++) approx(actual[i], expected[i], `R = Rz * Ry * Rx, element ${i}`)
})

check('the image: origin at the bottom left, +x right, +y up, in [0, 1]', () => {
    assert.deepEqual({ ...IMAGE, range: [...IMAGE.range] }, { origin: 'bottom-left', x: 'right', y: 'up', range: [0, 1] })
    // The conversion runs on the GPU; its rendered check is
    // test_camera_readback_render.mjs. Here: one formula, on both backends.
    assert.match(IMAGE_COORD_GLSL, /vec2 nmImageCoord\(vec2 fragCoord, vec2 tileOffset, vec2 fullResolution\)/)
    assert.match(IMAGE_COORD_WGSL, /fn nmImageCoord\(fragCoord: vec2<f32>, tileOffset: vec2<f32>, fullResolution: vec2<f32>\) -> vec2<f32>/)
    for (const source of [IMAGE_COORD_GLSL, IMAGE_COORD_WGSL]) {
        assert.match(source, /return \(fragCoord \+ tileOffset\) \/ fullResolution;/)
    }
})

check('vertex-stage clip conversions keep GLSL and WGSL effect vertex stages free of backend Y flips', () => {
    assert.match(VERTEX_CLIP_GLSL, /vec4 nmClipFromGL\(vec4 glClip\)/)
    assert.match(VERTEX_CLIP_GLSL, /vec4 nmImageToClip\(vec2 imageCoord\)/)
    assert.match(VERTEX_CLIP_WGSL, /fn nmClipFromGL\(glClip: vec4<f32>\) -> vec4<f32>/)
    assert.match(VERTEX_CLIP_WGSL, /fn nmImageToClip\(imageCoord: vec2<f32>\) -> vec4<f32>/)
    assert.match(VERTEX_CLIP_WGSL, /-glClip\.y/)
    assert.match(VERTEX_CLIP_WGSL, /-ndc\.y/)

    // Unreferenced or comment-only shaders are left untouched.
    const plainGlsl = '#version 300 es\nprecision highp float;\n// nmImageToClip(uv)\nvoid main() { gl_Position = vec4(0.0); }\n'
    assert.equal(injectVertexClipGLSL(plainGlsl), plainGlsl)
    const plainWgsl = '// nmImageToClip(uv)\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }\n'
    assert.equal(injectVertexClipWGSL(plainWgsl), plainWgsl)

    // Already-declared helpers are not duplicated.
    const declaredGlsl = `#version 300 es\nprecision highp float;\n${VERTEX_CLIP_GLSL}\nvoid main() { gl_Position = nmImageToClip(vec2(0.5)); }\n`
    assert.equal(injectVertexClipGLSL(declaredGlsl), declaredGlsl)
    const declaredWgsl = `${VERTEX_CLIP_WGSL}\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return nmImageToClip(vec2<f32>(0.5)); }\n`
    assert.equal(injectVertexClipWGSL(declaredWgsl), declaredWgsl)

    // GLSL injection inserts after #version, block comments, precision and #define.
    const callGlsl = '#version 300 es\n/* header */\nprecision highp float;\n#define FOO 1\nvoid main() { gl_Position = nmImageToClip(vec2(0.25, 0.75)); }\n'
    const injectedGlsl = injectVertexClipGLSL(callGlsl)
    assert.ok(injectedGlsl.indexOf('precision highp float;') < injectedGlsl.indexOf('vec4 nmImageToClip'))
    assert.ok(injectedGlsl.indexOf('#define FOO 1') < injectedGlsl.indexOf('vec4 nmImageToClip'))
    assert.ok(injectedGlsl.indexOf('vec4 nmImageToClip') < injectedGlsl.indexOf('void main()'))
    assert.ok(!injectedGlsl.includes('vec4 nmClipFromGL'), 'only the referenced helper is injected')

    // WGSL injection appends at the end so diagnostic line numbers stay intact.
    const callWgsl = '@vertex\nfn vs_main() -> @builtin(position) vec4<f32> {\n    return nmClipFromGL(vec4<f32>(0.0, 0.5, 0.0, 1.0));\n}'
    const injectedWgsl = injectVertexClipWGSL(callWgsl)
    assert.ok(injectedWgsl.startsWith(callWgsl), 'original WGSL lines remain at identical offsets')
    assert.ok(injectedWgsl.includes('fn nmClipFromGL'))
    assert.ok(!injectedWgsl.includes('fn nmImageToClip'), 'only the referenced helper is appended')

    // Line comments containing /* must not mask subsequent GLSL or WGSL calls.
    const glslLineComment = '#version 300 es\n// range /* 0..1\nvoid main() { gl_Position = nmClipFromGL(vec4(0.0)); }\n// end */\n'
    const injectedGlslLine = injectVertexClipGLSL(glslLineComment)
    assert.ok(injectedGlslLine.includes('vec4 nmClipFromGL(vec4 glClip)'), 'GLSL // /* comment does not mask active call')
    assert.ok(injectedGlslLine.indexOf('#version 300 es') < injectedGlslLine.indexOf('vec4 nmClipFromGL'))
    assert.ok(injectedGlslLine.indexOf('vec4 nmClipFromGL') < injectedGlslLine.indexOf('void main()'))

    const glslLineImage = '#version 300 es\n// note /* open\nvoid main() { gl_Position = nmImageToClip(vec2(0.5)); }\n// close */\n'
    assert.ok(injectVertexClipGLSL(glslLineImage).includes('vec4 nmImageToClip(vec2 imageCoord)'),
        'GLSL // /* comment does not mask nmImageToClip call')

    const wgslLineComment = '// note /* start\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return nmClipFromGL(vec4<f32>(0.0)); }\n// */\n'
    assert.ok(injectVertexClipWGSL(wgslLineComment).includes('fn nmClipFromGL('),
        'WGSL // /* comment does not mask active call')

    const wgslLineImage = '// note /* start\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return nmImageToClip(vec2<f32>(0.5)); }\n// */\n'
    assert.ok(injectVertexClipWGSL(wgslLineImage).includes('fn nmImageToClip('),
        'WGSL // /* comment does not mask nmImageToClip call')

    // Nested WGSL block comments neither trigger spurious injection nor mask real calls.
    const wgslNestedCommentOnly = '/* outer /* inner */ nmClipFromGL(vec4<f32>(0.0)) */\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return vec4<f32>(0.0); }\n'
    assert.equal(injectVertexClipWGSL(wgslNestedCommentOnly), wgslNestedCommentOnly,
        'nested WGSL block comment does not trigger spurious injection')

    const wgslNestedThenReal = '/* outer /* inner */ still commented */\n@vertex fn vs_main() -> @builtin(position) vec4<f32> { return nmClipFromGL(vec4<f32>(0.0)); }\n'
    assert.ok(injectVertexClipWGSL(wgslNestedThenReal).includes('fn nmClipFromGL('),
        'active call after nested WGSL block comment is still injected')

    // Physical line breaks and a shared precision line must not put the definition after its call.
    for (const eol of ['\r', '\r\n', '\n']) {
        const header = ['#version 300 es', '// vertex', '#define SCALE \\', '  1.0', 'precision /* ; */ highp float;'].join(eol)
        const main = 'void main() { gl_Position = nmClipFromGL(vec4(SCALE)); }'
        for (const separator of [eol, ' ']) {
            const result = injectVertexClipGLSL(header + separator + main)
            assert.ok(result.startsWith(header))
            const definition = result.indexOf('vec4 nmClipFromGL')
            assert.ok(definition >= header.length && definition < result.indexOf(main), 'clip helper precedes its use')
            assert.equal(injectVertexClipGLSL(result), result)
        }
    }

    // GLSL tracks multiple block-comment opens/closes on one header line.
    const glslMultiComment = '#version 300 es\n/* a */ /* b\nstill comment\n*/\nvoid main() { gl_Position = nmClipFromGL(vec4(0.0)); }\n'
    const injectedGlslMulti = injectVertexClipGLSL(glslMultiComment)
    assert.ok(injectedGlslMulti.indexOf('*/\nvec4 nmClipFromGL') > 0,
        'GLSL helper is inserted after the closing */ of a multi-comment header line')
    assert.ok(injectedGlslMulti.indexOf('vec4 nmClipFromGL') < injectedGlslMulti.indexOf('void main()'))

    // GLSL closing comment followed on the same line by code still injects outside the comment.
    const glslSameLineClose = '#version 300 es\n/* header\n*/ void main() { gl_Position = nmClipFromGL(vec4(0.0)); }\n'
    const injectedGlslSameLine = injectVertexClipGLSL(glslSameLineClose)
    assert.ok(injectedGlslSameLine.indexOf('*/\nvec4 nmClipFromGL') > 0,
        'GLSL helper is inserted after */ when code starts on the closing comment line')
    assert.ok(injectedGlslSameLine.indexOf('vec4 nmClipFromGL') < injectedGlslSameLine.indexOf('void main()'))

    // GLSL recognizes whitespace between # and version, extension, or define.
    const glslSpaced = '#  version 300 es\n#\textension GL_OES_standard_derivatives : enable\n#  define SCALE 2.0\nprecision highp float;\nvoid main() { gl_Position = nmClipFromGL(vec4(0.0)); }\n'
    const injectedGlslSpaced = injectVertexClipGLSL(glslSpaced)
    assert.ok(injectedGlslSpaced.startsWith('#  version 300 es\n'), 'spaced #  version stays on line 0')
    assert.ok(injectedGlslSpaced.indexOf('#\textension') < injectedGlslSpaced.indexOf('vec4 nmClipFromGL'))
    assert.ok(injectedGlslSpaced.indexOf('#  define SCALE 2.0') < injectedGlslSpaced.indexOf('vec4 nmClipFromGL'))
    assert.ok(injectedGlslSpaced.indexOf('precision highp float;') < injectedGlslSpaced.indexOf('vec4 nmClipFromGL'))
    assert.ok(injectedGlslSpaced.indexOf('vec4 nmClipFromGL') < injectedGlslSpaced.indexOf('void main()'))

    // Inline comment separating return type and helper name does not fuse tokens or cause duplicate injection.
    const glslCommentDeclared = '#version 300 es\nvec4/*c*/nmClipFromGL(vec4 glClip) { return glClip; }\nvoid main() { gl_Position = nmClipFromGL(vec4(0.0)); }\n'
    assert.equal(injectVertexClipGLSL(glslCommentDeclared), glslCommentDeclared,
        'block comment between return type and helper name still recognizes existing declaration')

    // Default fullscreen vertex shaders expose bottom-left imageCoord while keeping legacy uv intact.
    assert.match(DEFAULT_VERTEX_SHADER, /out vec2 v_texCoord;/)
    assert.match(DEFAULT_VERTEX_SHADER, /out vec2 v_imageCoord;/)
    assert.match(DEFAULT_VERTEX_SHADER_WGSL, /@location\(0\) uv: vec2<f32>/)
    assert.match(DEFAULT_VERTEX_SHADER_WGSL, /@location\(1\) imageCoord: vec2<f32>/)
    assert.match(DEFAULT_VERTEX_SHADER_WGSL, /out\.uv = pos \* 0\.5 \+ vec2<f32>\(0\.5, 0\.5\);/)
    assert.match(DEFAULT_VERTEX_SHADER_WGSL, /out\.imageCoord = vec2<f32>\(pos\.x \* 0\.5 \+ 0\.5, 0\.5 - pos\.y \* 0\.5\);/)
})

// ---------------------------------------------------------------------------
// The program camera
// ---------------------------------------------------------------------------

const TABLE = {
    pos: ['vec3', [0, 0, 5], [-100, 100]],
    target: ['vec3', [0, 0, 0], [-100, 100]],
    up: ['vec3', [0, 1, 0], [-1, 1]],
    fov: ['float', 60, [1, 179]],
    height: ['float', 2, [0.01, 100]],
    near: ['float', 0.1, [0.0001, 10000]],
    far: ['float', 1000, [0.0001, 10000]]
}

check('each field has its type, default and range for bindings', () => {
    assert.deepEqual(Object.keys(CAMERA_FIELDS), Object.keys(TABLE))
    for (const [name, [type, value, range]] of Object.entries(TABLE)) {
        const spec = CAMERA_FIELDS[name]
        assert.equal(spec.type, type, `${name} type`)
        assert.deepEqual(Array.isArray(spec.default) ? [...spec.default] : spec.default, value, `${name} default`)
        assert.deepEqual([...spec.range], range, `${name} range`)
        assert.ok(Object.isFrozen(spec) && Object.isFrozen(spec.range), `${name} is frozen`)
    }
    const camera = defaultProgramCamera()
    assert.deepEqual(camera, Object.fromEntries(Object.entries(TABLE).map(([name, [, value]]) => [name, value])))
    camera.pos[0] = 9
    assert.deepEqual(defaultProgramCamera().pos, [0, 0, 5], 'each default camera is a fresh copy')
    assert.deepEqual(validateProgramCamera(defaultProgramCamera()), defaultProgramCamera())
})

check("the defaults are the scene's defaults of today", () => {
    const defaults = defaultProgramCamera()
    for (const source of ['search synth\nscene(camera()).write(o0)', 'search synth\nscene(light()).write(o0)']) {
        const ir = compileScene(compile(source))
        assert.deepEqual(ir.camera, {
            fov: defaults.fov, near: defaults.near, far: defaults.far,
            position: defaults.pos, target: defaults.target
        }, source)
    }
    const node = new CameraNode({})
    assert.deepEqual([node.fov, node.near, node.far, node.target, node.up],
        [defaults.fov, defaults.near, defaults.far, defaults.target, defaults.up])
})

const refused = [
    [{ pos: [0, 0, 0] }, RangeError, /pos must not equal camera\.target/],
    [{ pos: [0, 0, 1e-46] }, RangeError, /pos must not equal/],
    [{ fov: 0 }, RangeError, /fov/],
    [{ fov: -1 }, RangeError, /fov/],
    [{ fov: 179.001 }, RangeError, /fov/],
    [{ height: 0 }, RangeError, /height/],
    [{ height: -2 }, RangeError, /height/],
    [{ near: 0 }, RangeError, /near/],
    [{ near: -0.1 }, RangeError, /near/],
    [{ far: 0.1 }, RangeError, /far/],
    [{ near: 2000 }, RangeError, /far/],
    [{ fov: NaN }, TypeError, /fov must be a finite number/],
    [{ far: Infinity }, TypeError, /far must be a finite number/],
    [{ fov: '60' }, TypeError, /fov/],
    [{ pos: [0, 0] }, TypeError, /pos must be three finite numbers/],
    [{ pos: [1e39, 0, 5] }, RangeError, /pos/],
    [{ target: [0, -1e39, 0] }, RangeError, /target/],
    [{ up: [0, 1, 1e39] }, RangeError, /up/],
    [{ up: [0, 1, NaN] }, TypeError, /up/],
    [{ target: null }, TypeError, /target/],
    [{ zoom: 2 }, TypeError, /no field 'zoom'/]
]
const accepted = [
    // A literal is checked by the rule alone, never by the binding range.
    { pos: [500, -200, 0] },
    { fov: 0.5 },
    { fov: 179 },
    { height: 1000 },
    { near: 1e-6, far: 1e-5 },
    { up: [0, 0, 0] },
    { up: [0, 0, 7] },
    { pos: [0, 10, 0] }
]

check('the rules refuse what they forbid and nothing else', () => {
    for (const [fields, type, message] of refused) {
        assert.throws(() => validateProgramCamera({ ...defaultProgramCamera(), ...fields }),
            error => error instanceof type && message.test(error.message), JSON.stringify(fields))
    }
    for (const fields of accepted) {
        assert.doesNotThrow(() => validateProgramCamera({ ...defaultProgramCamera(), ...fields }), JSON.stringify(fields))
    }
    const missing = defaultProgramCamera()
    delete missing.height
    assert.throws(() => validateProgramCamera(missing), /height must be a finite number/)
    assert.throws(() => validateProgramCamera(null), TypeError)
    assert.throws(() => validateProgramCamera([]), TypeError)
})

// ---------------------------------------------------------------------------
// The matrices
// ---------------------------------------------------------------------------

/** The scene's WGSL vertex stage, applied to a GL clip position (gbuffer.js). */
const webgpuFromGL = c => [c[0], -c[1], (c[2] + c[3]) * 0.5, c[3]]

check("the default camera's matrices are the scene's of today", () => {
    const camera = defaultProgramCamera()
    const node = new CameraNode({ position: camera.pos, target: camera.target, up: camera.up,
        fov: camera.fov, near: camera.near, far: camera.far })
    for (const [width, height] of SIZES) {
        const { view, projection } = matrices(camera, [width, height])
        assert.deepEqual(view, node.getViewMatrix(), `view at ${width}x${height}`)
        assert.deepEqual(projection, node.getProjectionMatrix(width / height), `projection at ${width}x${height}`)
        assert.deepEqual(projection, perspectiveMatrix(new Float32Array(16), 60, width / height, 0.1, 1000))
    }
})

check('perspective projects known points to known clip coordinates on both backends', () => {
    const camera = defaultProgramCamera()
    for (const [width, height] of SIZES) {
        const aspect = width / height
        const gl = matrices(camera, [width, height])
        const gpu = matrices(camera, [width, height], { backend: 'webgpu' })
        assert.deepEqual(gpu.view, gl.view)
        const points = [
            { at: [0, 0, 0], gl: [0, 0], w: 5 },
            { at: [0, 5 * TAN30, 0], gl: [0, 1], w: 5 },
            { at: [5 * TAN30 * aspect, 0, 0], gl: [1, 0], w: 5 },
            { at: [-10 * TAN30 * aspect, -10 * TAN30, -5], gl: [-1, -1], w: 10 }
        ]
        for (const point of points) {
            const c = clip(gl.projection, gl.view, point.at)
            const label = `${JSON.stringify(point.at)} at ${width}x${height}`
            approx(c[3], point.w, `${label} w`, 1e-4)
            approx(c[0] / c[3], point.gl[0], `${label} x`)
            approx(c[1] / c[3], point.gl[1], `${label} y`)
            const g = clip(gpu.projection, gpu.view, point.at)
            const expected = webgpuFromGL(c)
            for (let i = 0; i < 4; i++) approx(g[i], expected[i], `${label} WebGPU component ${i}`, 1e-4)
            approx(g[1] / g[3], -point.gl[1], `${label} WebGPU y is flipped`)
        }
        // Depth: the near plane is -1 in GL and 0 in WebGPU, the far plane 1 in both.
        approx(ndc(clip(gl.projection, gl.view, [0, 0, 4.9]))[2], -1, 'GL near', 1e-4)
        approx(ndc(clip(gpu.projection, gpu.view, [0, 0, 4.9]))[2], 0, 'WebGPU near', 1e-4)
        approx(ndc(clip(gl.projection, gl.view, [0, 0, -995]))[2], 1, 'GL far', 1e-4)
        approx(ndc(clip(gpu.projection, gpu.view, [0, 0, -995]))[2], 1, 'WebGPU far', 1e-4)
    }
})

check('orthographic takes the vertical extent height, the horizontal from the aspect', () => {
    const camera = { ...defaultProgramCamera(), height: 4 }
    for (const [width, height] of SIZES) {
        const aspect = width / height
        const gl = matrices(camera, [width, height], { projection: 'orthographic' })
        const gpu = matrices(camera, [width, height], { projection: 'orthographic', backend: 'webgpu' })
        for (const [point, expected] of [
            [[0, 2, 0], [0, 1]],
            [[0, 2, -40], [0, 1]],
            [[2 * aspect, 0, 0], [1, 0]],
            [[-2 * aspect, -2, 3], [-1, -1]]
        ]) {
            const label = `${JSON.stringify(point)} at ${width}x${height}`
            const c = clip(gl.projection, gl.view, point)
            approx(c[3], 1, `${label} w`)
            approx(c[0], expected[0], `${label} x`)
            approx(c[1], expected[1], `${label} y`)
            const g = clip(gpu.projection, gpu.view, point)
            const flipped = webgpuFromGL(c)
            for (let i = 0; i < 4; i++) approx(g[i], flipped[i], `${label} WebGPU component ${i}`)
        }
        approx(clip(gl.projection, gl.view, [0, 0, 4.9])[2], -1, 'GL near', 1e-4)
        approx(clip(gpu.projection, gpu.view, [0, 0, 4.9])[2], 0, 'WebGPU near', 1e-4)
        approx(clip(gl.projection, gl.view, [0, 0, -995])[2], 1, 'GL far', 1e-4)
        approx(clip(gpu.projection, gpu.view, [0, 0, -995])[2], 1, 'WebGPU far', 1e-4)
    }
})

check('a projection needs a known projection, backend and output size', () => {
    const camera = defaultProgramCamera()
    const out = new Float32Array(16)
    for (const badOutput of [
        null,
        undefined,
        { width: 0, height: 1 },
        { width: 1, height: 0 },
        { width: -10, height: 10 },
        { width: 10, height: -10 },
        { width: Number.NaN, height: 100 },
        { width: 100, height: Number.NaN },
        { width: Number.POSITIVE_INFINITY, height: Number.POSITIVE_INFINITY },
        { width: Number.POSITIVE_INFINITY, height: 100 },
        { width: 100, height: Number.POSITIVE_INFINITY },
        { width: Number.NEGATIVE_INFINITY, height: 100 },
        { width: '100', height: 100 }
    ]) {
        assert.throws(() => projectionMatrix(out, camera, badOutput), RangeError, `output=${String(badOutput?.width)}x${String(badOutput?.height)}`)
    }
    assert.throws(() => projectionMatrix(out, camera, { width: 1, height: 1 }, { projection: 'fisheye' }), RangeError)
    assert.throws(() => projectionMatrix(out, camera, { width: 1, height: 1 }, { backend: 'metal' }), RangeError)
})

// ---------------------------------------------------------------------------
// renderer.camera
// ---------------------------------------------------------------------------

check('renderer.camera reads and writes the program camera', () => {
    const renderer = new CanvasRenderer()
    const program = 'search synth\nnoise().write(o0)\nrender(o0)'
    renderer.currentDsl = program
    assert.ok(renderer.camera instanceof ProgramCamera)
    assert.deepEqual(renderer.camera.toJSON(), defaultProgramCamera())

    const writes = { pos: [1, 2, 3], target: [-1, 0.5, 2], up: [0, 0, 1], fov: 45, height: 8, near: 0.5, far: 50 }
    for (const [name, value] of Object.entries(writes)) {
        renderer.camera[name] = value
        assert.deepEqual(Array.isArray(value) ? [...renderer.camera[name]] : renderer.camera[name], value, `write ${name}`)
    }
    assert.deepEqual(renderer.camera.toJSON(), writes)

    // Reads are copies: a vec3 is frozen, so it cannot be changed around the rules.
    assert.ok(Object.isFrozen(renderer.camera.pos))
    assert.throws(() => { renderer.camera.pos[0] = 3 }, TypeError)
    const written = { ...writes, pos: [7, 7, 7] }
    const source = [7, 7, 7]
    renderer.camera.pos = source
    source[0] = 0
    assert.deepEqual(renderer.camera.toJSON(), written, 'a written array is copied')

    // A refused write throws and changes nothing. The refusals are stated
    // against the default camera.
    renderer.camera = defaultProgramCamera()
    assert.deepEqual(renderer.camera.toJSON(), defaultProgramCamera())
    for (const [fields, type] of refused) {
        const [name, value] = Object.entries(fields)[0]
        const before = renderer.camera.toJSON()
        assert.throws(() => { renderer.camera[name] = value }, name in CAMERA_FIELDS ? type : TypeError, `${name} = ${value}`)
        assert.throws(() => renderer.camera.set(fields), type)
        assert.deepEqual(renderer.camera.toJSON(), before, `refused ${JSON.stringify(fields)} leaves the camera as it was`)
    }
    renderer.camera.pos = [0, 0, 2]
    assert.throws(() => { renderer.camera.target = [0, 0, 2] }, RangeError)

    // Several fields are judged together: moving both pos and target through a
    // pair that would meet one at a time.
    renderer.camera = { pos: [0, 0, 5], target: [0, 0, 0] }
    assert.throws(() => { renderer.camera.pos = [0, 0, 0] }, RangeError)
    renderer.camera = { pos: [0, 0, 0], target: [0, 0, -5] }
    assert.deepEqual([[...renderer.camera.pos], [...renderer.camera.target]], [[0, 0, 0], [0, 0, -5]])
    assert.throws(() => { renderer.camera = { near: 5, far: 4 } }, RangeError)
    assert.equal(renderer.camera.near, 0.1)
    assert.throws(() => { renderer.camera = null }, TypeError)

    assert.equal(renderer.currentDsl, program, 'a camera write does not change the program text')
})

check('the public entry re-exports the program camera contract', () => {
    assert.equal(publicEntry.CAMERA_FIELDS, CAMERA_FIELDS, 'CAMERA_FIELDS is re-exported from shaders/src/index.js')
    assert.equal(publicEntry.defaultProgramCamera, defaultProgramCamera, 'defaultProgramCamera is re-exported from shaders/src/index.js')
    assert.equal(publicEntry.validateProgramCamera, validateProgramCamera, 'validateProgramCamera is re-exported from shaders/src/index.js')
    assert.deepEqual(publicEntry.validateProgramCamera(publicEntry.defaultProgramCamera()), defaultProgramCamera())
})

check('camera-contract enforces own fields, valid camera backing fields, and non-array camera objects', () => {
    assert.throws(() => validateProgramCamera(Object.create(defaultProgramCamera())), TypeError)

    for (const spoof of [
        { _state: 42, _written: {} },
        { _state: [], _written: 123 },
        { _state: null, _written: [] },
        [],
    ]) {
        assert.throws(() => commitProgramCamera(spoof, { fov: 50 }), TypeError)
        assert.throws(() => programCameraWrites(spoof), TypeError)
        assert.throws(() => clearProgramCameraWrites(spoof), TypeError)
        assert.throws(() => programCameraState(spoof), TypeError)
    }

    assert.throws(() => viewMatrix(new Float32Array(16), []), TypeError)
    assert.throws(() => projectionMatrix(new Float32Array(16), [], { width: 100, height: 100 }), TypeError)

    const cam = new ProgramCamera()
    cam.fov = 55
    assert.ok(programCameraWrites(cam).has('fov'))
    assert.equal(programCameraState(cam).fov, 55)
    commitProgramCamera(cam, { fov: 45 })
    assert.equal(cam.fov, 45)
    clearProgramCameraWrites(cam)
    assert.equal(programCameraWrites(cam).size, 0)
})

console.log(`camera contract: ${checks} checks passed`)
