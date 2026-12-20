import test from 'node:test'
import assert from 'node:assert/strict'

import {
    currentLandscape,
    currentLightInView,
    currentLit3d,
    currentMesh,
    currentParticle,
    currentValues,
    legacyLandscape,
    legacyLightInView,
    legacyLit3d,
    legacyLit3dLightInView,
    legacyMesh,
    legacyParticle,
    legacyValues,
    modeOf,
    nearOutput,
    proveProgram,
    readProgram,
} from './camera-migration-projection.mjs'

test('camera-migration-projection rejects non-finite pixels in nearOutput and zero or non-finite light vectors', () => {
    const out = { width: 1024, height: 1024 }
    assert.equal(nearOutput([512, 512], out), true)
    assert.throws(() => nearOutput([NaN, 0], out), RangeError)
    assert.throws(() => nearOutput([0, Infinity], out), RangeError)
    assert.throws(() => nearOutput([-Infinity, 10], out), RangeError)

    const baseCamera = { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 4, near: 0.1, far: 100 }
    assert.throws(() => currentLightInView({ camera: baseCamera, lightDirection: [0, 0, 0] }), RangeError)
    assert.throws(() => currentLightInView({ camera: baseCamera, lightDirection: [NaN, 1, 0] }), RangeError)
    const dir = currentLightInView({ camera: baseCamera, lightDirection: [0, 1, 0] })
    assert.equal(dir.length, 3)
    assert.ok(dir.every(Number.isFinite))
})

test('camera-migration-projection guards NUL-byte programs, legacyValues/currentValues args, and own light-in-view fields', () => {
    assert.throws(() => readProgram('render(o0)\0'), { name: 'TypeError', message: /readProgram requires a string source without NUL bytes/ })
    assert.throws(() => proveProgram('case\0bad', 'render(o0)'), { name: 'TypeError', message: /proveProgram requires a non-empty string name without NUL bytes/ })
    assert.throws(() => proveProgram('case', 'render(o0)\0'), { name: 'TypeError', message: /proveProgram requires a string source without NUL bytes/ })

    const validCall = { name: 'pointsRender', kwargs: {} }
    assert.throws(() => legacyValues(null, new Map(), 0), { name: 'TypeError', message: /legacyValues requires a call object/ })
    assert.throws(() => legacyValues({ name: 'pointsRender', kwargs: [] }, new Map(), 0), { name: 'TypeError', message: /legacyValues requires a call kwargs object/ })
    assert.throws(() => legacyValues(validCall, null, 0), { name: 'TypeError', message: /legacyValues requires a lets Map/ })
    assert.throws(() => legacyValues(validCall, new Map(), Number.NaN), { name: 'RangeError', message: /legacyValues requires a finite sample s/ })

    assert.throws(() => currentValues(null, null, new Map(), 0), { name: 'TypeError', message: /currentValues requires a call object/ })
    assert.throws(() => currentValues(validCall, 'bad', new Map(), 0), { name: 'TypeError', message: /currentValues requires a camera object when provided/ })
    assert.throws(() => currentValues({ name: 'pointsRender', kwargs: [] }, null, new Map(), 0), { name: 'TypeError', message: /currentValues requires a call kwargs object/ })
    assert.throws(() => currentValues(validCall, null, {}, 0), { name: 'TypeError', message: /currentValues requires a lets Map/ })
    assert.throws(() => currentValues(validCall, null, new Map(), Infinity), { name: 'RangeError', message: /currentValues requires a finite sample s/ })

    const baseCamera = { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 4, near: 0.1, far: 100 }
    assert.throws(() => legacyLightInView(null), { name: 'TypeError', message: /legacyLightInView requires a values object/ })
    assert.throws(
        () => legacyLightInView(Object.create({ mode: 'perspective', lightDirection: [0, 1, 0] })),
        { name: 'TypeError', message: /legacyLightInView requires a 3-element lightDirection array/ },
    )
    assert.throws(
        () => legacyLightInView({ mode: 'perspective', lightDirection: [0, Number.NaN, 0] }),
        { name: 'RangeError', message: /legacyLightInView requires finite lightDirection components/ },
    )

    assert.throws(() => legacyLit3dLightInView(null), { name: 'TypeError', message: /legacyLit3dLightInView requires a values object/ })
    assert.throws(
        () => legacyLit3dLightInView(Object.create({ cameraPosition: [0, 0, 1], lightDirection: [0, 1, 0] })),
        { name: 'TypeError', message: /legacyLit3dLightInView requires a 3-element cameraPosition array/ },
    )
    assert.throws(
        () => legacyLit3dLightInView({ cameraPosition: [0, 0, 0], lightDirection: [0, 1, 0] }),
        { name: 'RangeError', message: /legacyLit3dLightInView requires a non-zero finite cameraPosition/ },
    )
    assert.throws(
        () => legacyLit3dLightInView({ cameraPosition: [1e308, 0, 0], lightDirection: [0, 1, 0] }),
        { name: 'RangeError', message: /legacyLit3dLightInView requires a non-zero finite cameraPosition/ },
    )
    assert.throws(
        () => legacyLit3dLightInView({ cameraPosition: [0, 0, 1], lightDirection: [0, 1] }),
        { name: 'TypeError', message: /legacyLit3dLightInView requires a 3-element lightDirection array/ },
    )

    assert.throws(() => currentLightInView(null), { name: 'TypeError', message: /currentLightInView requires a values object/ })
    assert.throws(
        () => currentLightInView(Object.create({ camera: baseCamera, lightDirection: [0, 1, 0] })),
        { name: 'TypeError', message: /currentLightInView requires an own camera object/ },
    )
    assert.throws(
        () => currentLightInView({ camera: baseCamera }),
        { name: 'TypeError', message: /normalize requires a non-empty numeric vector/ },
    )
})

test('camera-migration-projection validates projection inputs, member viewMode paths, and cyclic let bindings', () => {
    const out = { width: 1024, height: 1024 }
    const badOut = { width: 0, height: 1024 }
    const baseCamera = { pos: [0, 0, 5], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 4, near: 0.1, far: 100 }

    const legacyFns = [
        ['legacyParticle', legacyParticle],
        ['legacyLandscape', legacyLandscape],
        ['legacyMesh', legacyMesh],
        ['legacyLit3d', legacyLit3d],
    ]
    for (const [name, fn] of legacyFns) {
        assert.throws(() => fn([0, Number.NaN, 0], {}, out), { name: 'RangeError', message: new RegExp(`${name} requires finite point components`) })
        assert.throws(() => fn([0, 0, 0], null, out), { name: 'TypeError', message: new RegExp(`${name} requires a values object`) })
        assert.throws(() => fn([0, 0, 0], {}, badOut), { name: 'RangeError', message: new RegExp(`${name} requires positive finite output width and height`) })
    }
    assert.throws(
        () => legacyLit3d([0, 0, 0], Object.create({ cameraPosition: [0, 0, 1] }), out),
        { name: 'TypeError', message: /legacyLit3d requires a 3-element cameraPosition array/ },
    )
    assert.equal(legacyLit3d([0, 0, 0], { cameraPosition: [1e308, 0, 0] }, out), null)

    const currentFns = [
        ['currentParticle', currentParticle],
        ['currentLandscape', currentLandscape],
        ['currentMesh', currentMesh],
        ['currentLit3d', currentLit3d],
    ]
    for (const [name, fn] of currentFns) {
        assert.throws(() => fn([0, Infinity, 0], { camera: baseCamera }, out), { name: 'RangeError', message: new RegExp(`${name} requires finite point components`) })
        assert.throws(() => fn([0, 0, 0], null, out), { name: 'TypeError', message: new RegExp(`${name} requires a values object`) })
        assert.throws(() => fn([0, 0, 0], Object.create({ camera: baseCamera }), out), { name: 'TypeError', message: new RegExp(`${name} requires an own camera object`) })
        assert.throws(() => fn([0, 0, 0], { camera: baseCamera }, badOut), { name: 'RangeError', message: new RegExp(`${name} requires positive finite output width and height`) })
    }

    assert.equal(modeOf({ kwargs: { viewMode: { type: 'Member', path: null } } }, 'points'), null)
    assert.equal(modeOf({ kwargs: { viewMode: { type: 'Member', path: [] } } }, 'points'), null)
    assert.equal(modeOf({ kwargs: { viewMode: { type: 'Member', path: ['viewMode', 'ortho'] } } }, 'points'), 'ortho')

    const cyclicLets = new Map([
        ['a', { type: 'Ident', name: 'b' }],
        ['b', { type: 'Ident', name: 'a' }],
    ])
    assert.throws(
        () => legacyValues({ name: 'pointsRender', kwargs: { zoom: { type: 'Ident', name: 'a' } } }, cyclicLets, 0.5),
        { name: 'RangeError', message: /cyclic let binding: b/ },
    )
    assert.throws(
        () => legacyValues({ name: 'pointsRender', kwargs: { zoom: { type: 'Unary', arg: null } } }, new Map(), 0.5),
        { name: 'TypeError', message: /cannot evaluate invalid expression node/ },
    )
})
