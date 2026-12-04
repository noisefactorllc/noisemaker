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
