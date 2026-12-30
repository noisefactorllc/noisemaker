import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compile } from '../src/lang/index.js'

const run = body => compile('search synth, filter\n' + body + '\nrender(o0)')

test('standalone camera diagnoses duplicate stateful signal IDs consistently with scene camera', () => {
    const camExpr = 'camera(fov: smooth(time, tau: 0.1, _id: "lens") + pulse(1, _id: "lens"))'
    const standalone = run(camExpr + '\nread(o1).write(o0)')
    const nested = run(`scene(${camExpr}, mesh("box")).write(o0)`)

    assert.deepEqual(nested.diagnostics.map(d => d.code), ['S010'])
    assert.deepEqual(standalone.diagnostics.map(d => d.code), ['S010'])
    assert.equal(standalone.diagnostics[0].message, nested.diagnostics[0].message)
    assert.deepEqual(standalone.diagnostics[0].location, {
        line: 2,
        column: camExpr.lastIndexOf('"lens"') + 1
    })
    assert.equal(standalone.plans[0].chain[0].temp, 0)
    assert.equal(standalone.plans[0].chain[1].temp, 1)
})

test('standalone camera accepts distinct stateful signal IDs and diagnoses missing or invalid IDs with exact locations', () => {
    const distinct = run('camera(fov: smooth(time, tau: 0.1, _id: "lens") + pulse(1, _id: "beat"))\nread(o1).write(o0)')
    assert.deepEqual(distinct.diagnostics, [])
    assert.equal(distinct.plans[0].chain[0].temp, 0)
    assert.equal(distinct.plans[0].chain[1].temp, 1)

    const missingLine = 'camera(fov: smooth(time, tau: 0.1))'
    const missing = run(missingLine + '\nread(o1).write(o0)')
    assert.deepEqual(missing.diagnostics.map(d => d.code), ['S001'])
    assert.match(missing.diagnostics[0].message, /_id/)
    assert.deepEqual(missing.diagnostics[0].location, {
        line: 2,
        column: missingLine.indexOf('smooth(') + 1
    })

    const badIdLine = 'camera(fov: pulse(1, _id: "1bad"))'
    const badId = run(badIdLine + '\nread(o1).write(o0)')
    assert.deepEqual(badId.diagnostics.map(d => d.code), ['S001'])
    assert.deepEqual(badId.diagnostics[0].location, {
        line: 2,
        column: badIdLine.indexOf('"1bad"') + 1
    })
})

test('standalone camera stateful IDs settle in statement order against chain elements and preserve let/part behavior', () => {
    const camLine = 'camera(fov: smooth(time, tau: 0.1, _id: "lens"))'
    const readLine = 'read(o1, _id: "lens").write(o0)'

    const cameraFirst = run(camLine + '\n' + readLine)
    assert.deepEqual(cameraFirst.diagnostics.map(d => d.code), ['S010'])
    assert.deepEqual(cameraFirst.diagnostics[0].location, {
        line: 3,
        column: readLine.indexOf('"lens"') + 1
    })
    assert.equal(cameraFirst.plans[0].chain[0].idDuplicate, true)

    const chainFirst = run(readLine + '\n' + camLine)
    assert.deepEqual(chainFirst.diagnostics.map(d => d.code), ['S010'])
    assert.deepEqual(chainFirst.diagnostics[0].location, {
        line: 3,
        column: camLine.indexOf('"lens"') + 1
    })
    assert.equal(chainFirst.plans[0].chain[0].idDuplicate, undefined)

    const letLine = 'let sig = smooth(time, tau: 0.1, _id: "shared")'
    const letReuse = run(letLine + '\ncamera(fov: sig + sig)\nread(o1).write(o0)')
    assert.deepEqual(letReuse.diagnostics.map(d => d.code), ['S011'])
    assert.deepEqual(letReuse.diagnostics[0].location, {
        line: 2,
        column: letLine.indexOf('"shared"') + 1
    })

    const part = 'part layer { scene(mesh("box", pos: [integrate(1, _id: "sum"), 0, 0])).write(o0) }\nuse(layer)\nuse(layer)'
    assert.deepEqual(run(part).diagnostics, [])
})
