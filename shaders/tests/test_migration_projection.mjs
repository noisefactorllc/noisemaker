// The camera migration keeps framing: every rule fixture and every engine
// corpus program projects within half a pixel of 1.x, by the proof in
// camera-migration-projection.mjs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { OUTPUTS, provable, proveProgram } from './camera-migration-projection.mjs'

const FIXTURES = JSON.parse(fs.readFileSync(new URL('./fixtures/migration/camera.json', import.meta.url), 'utf8'))

test('every rule fixture projects within half a pixel of 1.x', () => {
    for (const [name, fixture] of Object.entries(FIXTURES)) {
        if (!fixture.proof) continue
        const checked = proveProgram(name, fixture.dsl)
        assert.ok(checked > 0, `${name}: no point was checked`)
    }
})

test('a renderer that only the report exempts is not checked, and one in flat mode has no view to check', () => {
    assert.deepEqual(provable([{ kind: 'case', case: 1, line: 3 }], 3), [OUTPUTS[0]])
    assert.deepEqual(provable([{ kind: 'case', case: 3, line: 3 }], 3), [])
    assert.deepEqual(provable([{ kind: 'case', case: 8, line: 3 }, { kind: 'case', case: 7, line: 3 }], 3), OUTPUTS)
})

test('the engine corpus programs project within half a pixel of 1.x', () => {
    const files = []
    const visit = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir)
            if (entry.isDirectory()) visit(path)
            else if (entry.name.endsWith('.json')) files.push(path)
        }
    }
    visit(new URL('./fixtures/', import.meta.url))
    visit(new URL('../effects/', import.meta.url))
    let programs = 0
    let checked = 0
    for (const file of files) {
        if (file.href.includes('/fixtures/migration/')) continue
        let data
        try { data = JSON.parse(fs.readFileSync(file, 'utf8')) } catch { continue }
        const src = typeof data?.dsl === 'string' ? data.dsl : typeof data?.program === 'string' ? data.program : null
        if (!src || !/\b(renderLandscape3d|pointsRender|pointsBillboardRender)\b/.test(src)) continue
        if (/^\s*migration\s+\d+/m.test(src)) continue
        programs++
        checked += proveProgram(file.pathname.split('/shaders/').at(-1), src)
    }
    // A program that the 2.x line migrated holds the directive, so its 1.x
    // text, which migrated-programs.json lists, is the program to prove.
    const migrated = JSON.parse(fs.readFileSync(new URL('./fixtures/migration/migrated-programs.json', import.meta.url), 'utf8'))
    for (const { file, pointer, program } of migrated.programs) {
        if (!/\b(renderLandscape3d|pointsRender|pointsBillboardRender)\b/.test(program)) continue
        programs++
        checked += proveProgram(`${file}#${pointer}`, program)
    }
    assert.ok(programs > 0 && checked > 0, `${programs} programs, ${checked} points`)
})

test('render/meshRender and render/renderLit3d migration rules project within half a pixel of 1.x', () => {
    const cases = [
        ['meshRender defaults', 'search render\nmeshLoader().meshRender().write(o0)\nrender(o0)'],
        ['meshRender non-zero offset, rotation, translation, viewScale', 'search render\nmeshLoader().meshRender(scale: 1.2, offsetX: 0.35, offsetY: -0.25, offsetZ: 0.4, rotateX: 35, rotateY: -50, rotateZ: 22, posX: 0.6, posY: -0.4, viewScale: 1.75).write(o0)\nrender(o0)'],
        ['meshRender two chains different viewScale', 'search render\nmeshLoader().meshRender(rotateX: 25, viewScale: 2).write(o0)\nmeshLoader().meshRender(rotateY: -40, posX: 0.5, viewScale: 0.6).write(o1)\nrender(o0)'],
        ['meshRender bound offset, rotation, translation, viewScale', 'search render\nlet s = osc(type: oscKind.saw, min: 0.47, max: 0.53)\nmeshLoader().meshRender(offsetX: osc(min: 0.45, max: 0.55), rotateX: s, rotateY: osc(min: 0.1, max: 0.9), rotateZ: 15, posX: s, posY: osc(min: 0.48, max: 0.52), viewScale: osc(min: 0.05, max: 0.2)).write(o0)\nrender(o0)'],
        ['meshRender with ortho landscape', 'search synth, synth3d, render\nheightmap3d(heightTex: solid()).renderLandscape3d(viewMode: ortho).write(o1)\nmeshLoader().meshRender(rotateX: 20, rotateY: 30, posY: 0.25, viewScale: 1.4).write(o0)\nrender(o0)'],
        ['renderLit3d defaults', 'search synth3d, render\nnoise3d().renderLit3d().write(o0)\nrender(o0)'],
        ['renderLit3d arbitrary cameraPosition and lightDirection', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0.45, -0.3, 0.8], lightDirection: [-0.4, 0.8, 0.3], orbitSpeed: 2).write(o0)\nrender(o0)'],
        ['renderLit3d top-down pole guard', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0, 1, 0], lightDirection: [0.5, 0.5, 1]).write(o0)\nrender(o0)'],
        ['renderLit3d bottom-up pole guard', 'search synth3d, render\nnoise3d().renderLit3d(cameraPosition: [0, -1, 0], lightDirection: [0.2, -0.7, 0.5]).write(o0)\nrender(o0)'],
        ['renderLit3d with scene camera', 'search synth, synth3d, render\nscene(camera(pos: [1.5, 1, 3.5], target: [0.1, -0.2, 0], up: [0, 1, 0], fov: 72), mesh("box")).write(o1)\nnoise3d().renderLit3d(cameraPosition: [0.3, 0.4, 0.9], lightDirection: [0.5, 0.5, 1]).write(o0)\nrender(o0)'],
        ['renderLit3d with perspective pointsRender', 'search synth, synth3d, render\nsolid().pointsRender(viewMode: perspective, fieldOfView: 85).write(o1)\nnoise3d().renderLit3d(cameraPosition: [-0.25, 0.5, 0.75]).write(o0)\nrender(o0)'],
    ]
    for (const [name, dsl] of cases) {
        const checked = proveProgram(name, dsl)
        assert.ok(checked > 0, `${name}: checked points > 0`)
    }
})
