import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { compile, unparse } from '../src/lang/index.js'
import { compileScene } from '../src/rendering/scene-compiler.js'

function sceneSummary(compiled) {
    const scene = compileScene(compiled)
    return {
        camera: scene.camera,
        lights: scene.lights,
        materials: scene.materials,
        meshes: scene.meshes
    }
}

describe('detached scene AST declaration recovery', () => {
    it('recovers camera fov, light intensity, box size, position, and material color when all or some declarations are removed', () => {
        const src = [
            'search filter',
            'let sz = [2, 2, 2]',
            'let p = [1, 2, 3]',
            'let fovVal = 55',
            'let lum = 2.5',
            'let col = [1, 0.5, 0]',
            'scene(',
            '  camera(fov: fovVal),',
            '  light(type: "directional", intensity: lum),',
            '  mesh("box", size: sz, pos: p).material(solid(color: col))',
            ').write(o0)',
            'render(o0)'
        ].join('\n')

        const compiled = compile(src)
        assert.deepEqual(compiled.diagnostics, [])
        const expected = sceneSummary(compiled)

        // Normal save with all declarations intact preserves all live names
        const normalSaved = unparse(compiled)
        assert.match(normalSaved, /fov: fovVal/)
        assert.match(normalSaved, /intensity: lum/)
        assert.match(normalSaved, /size: sz/)
        assert.match(normalSaved, /pos: p/)
        assert.match(normalSaved, /color: col/)
        assert.deepEqual(sceneSummary(compile(normalSaved)), expected)

        // Full detachment replaces every unavailable name with its resolved literal
        const fullSaved = unparse({ ...compiled, vars: [] })
        assert.match(fullSaved, /fov: 55/)
        assert.match(fullSaved, /intensity: 2\.5/)
        assert.match(fullSaved, /size: \[2, 2, 2\]/)
        assert.match(fullSaved, /pos: \[1, 2, 3\]/)
        assert.match(fullSaved, /color: \[1, 0\.5, 0\]/)
        assert.doesNotMatch(fullSaved, /\b(?:fovVal|lum|sz|col)\b/)
        const fullRecompiled = compile(fullSaved)
        assert.deepEqual(fullRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(fullRecompiled), expected)
        assert.equal(unparse(fullRecompiled), fullSaved)

        // Partial detachment keeps visible declarations while recovering detached values
        const partial = { ...compiled, vars: compiled.vars.filter(v => v.name === 'fovVal' || v.name === 'col') }
        const partialSaved = unparse(partial)
        assert.match(partialSaved, /fov: fovVal/)
        assert.match(partialSaved, /color: col/)
        assert.match(partialSaved, /intensity: 2\.5/)
        assert.match(partialSaved, /size: \[2, 2, 2\]/)
        assert.match(partialSaved, /pos: \[1, 2, 3\]/)
        const partialRecompiled = compile(partialSaved)
        assert.deepEqual(partialRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(partialRecompiled), expected)
        assert.equal(unparse(partialRecompiled), partialSaved)
    })

    it('preserves comments, nested array element bindings, and expression bindings when declarations are detached', () => {
        const annotatedSrc = [
            'search filter',
            'let sz = [2, 2, 2]',
            'let p = [1, 2, 3]',
            'let fovVal = 55',
            'let lum = 2.5',
            'let col = [1, 0.5, 0]',
            'scene(',
            '  camera(/* cam */ fov: fovVal),',
            '  light(type: "directional", /* bright */ intensity: lum),',
            '  mesh("box", /* dims */ size: sz, /* at */ pos: p).material(solid(/* tint */ color: col))',
            ').write(o0)',
            'render(o0)'
        ].join('\n')

        const annotated = compile(annotatedSrc)
        assert.deepEqual(annotated.diagnostics, [])
        const expectedAnnotated = sceneSummary(annotated)
        const detachedAnnotated = unparse({ ...annotated, vars: [] })
        for (const comment of ['/* cam */', '/* bright */', '/* dims */', '/* at */', '/* tint */']) {
            assert.equal(detachedAnnotated.split(comment).length - 1, 1, `expected ${comment} once in:\n${detachedAnnotated}`)
        }
        assert.match(detachedAnnotated, /\/\* cam \*\/\s*\n\s*fov: 55/)
        assert.match(detachedAnnotated, /\/\* bright \*\/\s*\n\s*intensity: 2\.5/)
        assert.match(detachedAnnotated, /\/\* dims \*\/\s*\n\s*size: \[2, 2, 2\]/)
        assert.match(detachedAnnotated, /\/\* at \*\/\s*\n\s*pos: \[1, 2, 3\]/)
        assert.match(detachedAnnotated, /\/\* tint \*\/\s*\n\s*color: \[1, 0\.5, 0\]/)
        const annotatedRecompiled = compile(detachedAnnotated)
        assert.deepEqual(annotatedRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(annotatedRecompiled), expectedAnnotated)
        assert.equal(unparse(annotatedRecompiled), detachedAnnotated)

        // Nested array element binding under full and partial detachment
        const nestedSrc = [
            'search filter',
            'let w = 2',
            'let sz = [w, 3, 4]',
            'scene(mesh("box", size: sz)).write(o0)',
            'render(o0)'
        ].join('\n')
        const nested = compile(nestedSrc)
        assert.deepEqual(nested.diagnostics, [])
        const expectedNested = sceneSummary(nested)
        const nestedFull = unparse({ ...nested, vars: [] })
        assert.match(nestedFull, /size: \[2, 3, 4\]/)
        assert.deepEqual(sceneSummary(compile(nestedFull)), expectedNested)
        assert.equal(unparse(compile(nestedFull)), nestedFull)

        const nestedPartial = unparse({ ...nested, vars: nested.vars.filter(v => v.name === 'w') })
        assert.match(nestedPartial, /size: \[w, 3, 4\]/)
        assert.deepEqual(sceneSummary(compile(nestedPartial)), expectedNested)
        assert.equal(unparse(compile(nestedPartial)), nestedPartial)

        // Unary/binary expression lets detached from vars
        const exprSrc = [
            'search filter',
            'let neg = -2',
            'let fovVal = 40 + 15',
            'scene(camera(fov: fovVal), mesh("box", pos: [neg, 0, 0])).write(o0)',
            'render(o0)'
        ].join('\n')
        const exprCompiled = compile(exprSrc)
        assert.deepEqual(exprCompiled.diagnostics, [])
        const expectedExpr = sceneSummary(exprCompiled)
        const exprDetached = unparse({ ...exprCompiled, vars: [] })
        assert.match(exprDetached, /fov: 55/)
        assert.match(exprDetached, /pos: \[-2, 0, 0\]/)
        assert.doesNotMatch(exprDetached, /\b(?:neg|fovVal)\b/)
        assert.deepEqual(sceneSummary(compile(exprDetached)), expectedExpr)
        assert.equal(unparse(compile(exprDetached)), exprDetached)
    })

    it('preserves saved mesh controls and handles detached declarations in saved meshes and compiled if branches', () => {
        const meshSrc = [
            'search filter',
            'let sz = [2, 2, 2]',
            'let p = [1, 2, 3]',
            'let unitBox = mesh("box", size: sz, pos: p)',
            'scene(unitBox).write(o0)',
            'render(o0)'
        ].join('\n')

        const meshCompiled = compile(meshSrc)
        assert.deepEqual(meshCompiled.diagnostics, [])
        const expectedMesh = sceneSummary(meshCompiled)

        // Normal save keeps saved mesh control `scene(unitBox)`
        const normalMesh = unparse(meshCompiled)
        assert.match(normalMesh, /scene\(\s*\n\s*unitBox\s*\n\)/)
        assert.deepEqual(sceneSummary(compile(normalMesh)), expectedMesh)

        // Full detachment recovers the mesh definition and its values
        const fullMesh = unparse({ ...meshCompiled, vars: [] })
        assert.match(fullMesh, /mesh\("box", size: \[2, 2, 2\], pos: \[1, 2, 3\]\)/)
        assert.doesNotMatch(fullMesh, /\b(?:unitBox|sz|p)\b/)
        const fullMeshRecompiled = compile(fullMesh)
        assert.deepEqual(fullMeshRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(fullMeshRecompiled), expectedMesh)
        assert.equal(unparse(fullMeshRecompiled), fullMesh)

        // Partial detachment removing only `unitBox` keeps visible `sz` and `p`
        const partialMesh = unparse({ ...meshCompiled, vars: meshCompiled.vars.filter(v => v.name !== 'unitBox') })
        assert.match(partialMesh, /mesh\("box", size: sz, pos: p\)/)
        const partialMeshRecompiled = compile(partialMesh)
        assert.deepEqual(partialMeshRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(partialMeshRecompiled), expectedMesh)
        assert.equal(unparse(partialMeshRecompiled), partialMesh)

        // Unshadowed saved scene geometry preserves visible names when intact and recovers values when detached
        const savedSceneSrc = [
            'search filter',
            'let sz = [2, 2, 2]',
            'let s = scene(mesh("box", size: sz))',
            's().write(o0)',
            'render(o0)'
        ].join('\n')
        const savedSceneCompiled = compile(savedSceneSrc)
        assert.deepEqual(savedSceneCompiled.diagnostics, [])
        const expectedSavedScene = sceneSummary(savedSceneCompiled)
        const savedSceneNormal = unparse(savedSceneCompiled)
        assert.match(savedSceneNormal, /size: sz/)
        assert.deepEqual(sceneSummary(compile(savedSceneNormal)), expectedSavedScene)
        const savedSceneDetached = unparse({ ...savedSceneCompiled, vars: [] })
        assert.match(savedSceneDetached, /size: \[2, 2, 2\]/)
        assert.doesNotMatch(savedSceneDetached, /\bsz\b/)
        const savedSceneDetachedRecompiled = compile(savedSceneDetached)
        assert.deepEqual(savedSceneDetachedRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(savedSceneDetachedRecompiled), expectedSavedScene)
        assert.equal(unparse(savedSceneDetachedRecompiled), savedSceneDetached)

        // Compiled if branch preserves visible lets and recovers detached values
        const ifSrc = [
            'search filter',
            'let fovVal = 55',
            'let sz = [2, 2, 2]',
            'if (true) {',
            '  scene(camera(fov: fovVal), mesh("box", size: sz)).write(o0)',
            '}',
            'render(o0)'
        ].join('\n')
        const ifCompiled = compile(ifSrc)
        assert.deepEqual(ifCompiled.diagnostics, [])
        const expectedIf = sceneSummary(ifCompiled)
        assert.match(unparse(ifCompiled), /fov: fovVal/)
        assert.match(unparse(ifCompiled), /size: sz/)
        const ifDetached = unparse({ ...ifCompiled, vars: [] })
        assert.match(ifDetached, /fov: 55/)
        assert.match(ifDetached, /size: \[2, 2, 2\]/)
        const ifRecompiled = compile(ifDetached)
        assert.deepEqual(ifRecompiled.diagnostics, [])
        assert.deepEqual(sceneSummary(ifRecompiled), expectedIf)
        assert.equal(unparse(ifRecompiled), ifDetached)
    })
})
