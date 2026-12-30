#!/usr/bin/env node
//
// The AI development contract's texture and frame-lifetime sections describe
// four behaviors that recent engine changes reshaped: which global surfaces
// keep their final frame-local bindings when an update pass is skipped, the
// WebGPU path a persistent texture takes on resize, how WebGPU uploads a 2D
// canvas, and which sampler an unauthored 3D binding gets. This guard pins
// the corrected statements to their implementations in both directions: the
// statement must be present in `llms-full.txt`, and the source must still
// implement it. Removing either side turns the JS suite red instead of
// waiting for an audit.
//
// Run: node shaders/tests/test_contract_frame_lifetime.mjs

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Pipeline } from '../src/runtime/pipeline.js'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const read = (relative) => readFileSync(`${repoRoot}/${relative}`, 'utf8')

const contract = read('llms-full.txt')
const pipeline = read('shaders/src/runtime/pipeline.js')
const webgpu = read('shaders/src/runtime/backends/webgpu.js')

describe('AI development contract tracks the frame-lifetime behaviors', () => {
    test('feedback and persistent surfaces keep final bindings across skipped writes', () => {
        assert.match(contract,
            /Graph feedback surfaces — a surface that a pass reads before any\s+pass writes it and that a later pass writes — and surfaces whose global\s+texture spec sets `persistent: true` preserve their final frame-local\s+bindings too/,
            'llms-full.txt no longer documents feedback and persistent binding persistence')
        assert.match(contract,
            /A surface written before it is first\s+read is frame-local scratch and still swaps/,
            'llms-full.txt no longer distinguishes frame-local scratch from feedback')
        // The feedback set is reads-before-write intersected with writes.
        assert.match(pipeline, /const readBeforeWriteSurfaces = new Set\(\)/)
        assert.match(pipeline,
            /this\._feedbackSurfaces = new Set\(\)\s+const readBeforeWriteList = snapshotSet\(readBeforeWriteSurfaces\)\s+for \(let i = 0; i < readBeforeWriteList\.length; i\+\+\) \{\s+const name = readBeforeWriteList\[i\]\s+if \(SET_HAS\.call\(writtenSurfaces, name\)\) SET_ADD\.call\(this\._feedbackSurfaces, name\)\s+\}/)
        // swapBuffers persists state surfaces, feedback surfaces, and explicitly
        // persistent globals: it asks keepsFinalBindings(), which holds all three.
        assert.match(pipeline,
            /\n    swapBuffers\(\) \{\n(?:(?!\n    \}\n)[\s\S])*?if \(this\.keepsFinalBindings\(name\)\) \{/,
            'swapBuffers() no longer asks keepsFinalBindings() which surfaces keep their final bindings')
        assert.match(pipeline,
            /\n    keepsFinalBindings\(name\) \{\n\s+return isStateSurfaceName\(name\) \|\| this\._feedbackSurfaces\?\.has\(name\) === true \|\|\s+this\.graph\?\.textures\?\.get\?\.\(`global_\$\{name\}`\)\?\.persistent === true\n/,
            'keepsFinalBindings() no longer keeps state, feedback and persistent surfaces')
    })

    test('only a surface read before a later write keeps feedback bindings', () => {
        const passes = [
            { id: 'first', inputs: { prior: 'global_o0', external: 'global_o2' }, outputs: { out: 'global_o1' } },
            { id: 'second', inputs: { temp: 'global_o1' }, outputs: { out: 'global_o0' } }
        ]
        const instance = new Pipeline({ passes, textures: new Map() }, { createTexture() {} })
        instance.createSurfaces()
        assert.equal(instance.keepsFinalBindings('o0'), true)
        assert.equal(instance.keepsFinalBindings('o1'), false)
        assert.equal(instance.keepsFinalBindings('o2'), false)
    })

    test('a mipmapped persistent source resamples on WebGPU resize even at matching dimensions', () => {
        assert.match(contract,
            /a mipmapped\s+source always takes the resample path, even at matching\s+dimensions/,
            'llms-full.txt no longer documents the mipmapped persistent-resize path')
        assert.match(pipeline, new RegExp(
            'A mipmapped source is copied through the WebGPU resample\\n\\s*// path even when this temporary has the same dimensions\\.'))
        // The temporary must be renderable for the resample pass.
        assert.match(pipeline, /usage: \['render', 'sample', 'copySrc', 'copyDst'\]/)
        assert.match(webgpu,
            /srcTex\.width !== dstTex\.width \|\| srcTex\.height !== dstTex\.height \|\|\s+srcTex\.mipLevels > 1 \|\| dstTex\.mipLevels > 1/,
            'webgpu.js copyTexture no longer routes mipmapped sources to the resample pass')
    })

    test('WebGPU uploads willReadFrequently canvases from getImageData', () => {
        assert.match(contract,
            /A 2D canvas created with `willReadFrequently` keeps its pixels in CPU memory, so WebGPU\s+uploads it from `getImageData\(\)` through `queue\.writeTexture\(\)`/,
            'llms-full.txt no longer documents the willReadFrequently canvas upload path')
        assert.match(contract,
            /`copyExternalImageToTexture` would unpremultiply on the GPU and round low-alpha texels\s+differently/,
            'llms-full.txt no longer states why the canvas path must match WebGL2 bytes')
        assert.match(webgpu, /getContextAttributes\?\.\(\)\.willReadFrequently/,
            'webgpu.js no longer gates the getImageData upload on willReadFrequently')
        // The getImageData path runs only when the caller hands over the
        // source's own 2D context. Asking the canvas for one here would give
        // a context-less canvas a 2D context for good and lock out the
        // renderer's WebGPU or WebGL2 context.
        assert.match(webgpu, /const optContext2d = opts && Object\.hasOwn\(opts, 'context2d'\) \? opts\.context2d : undefined[\s\S]*?const context2d = optContext2d\?\.canvas === source \? optContext2d : null/,
            'webgpu.js no longer takes the getImageData path only from a caller-passed context')
        // The pipeline passes the effect overlay's context, so willReadFrequently
        // overlays keep their byte-exact WebGPU parity.
        // The upload turns the canvas over unless a capability declares the
        // orientation 'none'; every built-in overlay takes the default, flipY.
        assert.match(pipeline,
            /updateTextureFromSource\(texId, canvas, \{ flipY: orientation !== 'none', context2d: canvas\.getContext\?\.\('2d'\) \}\)/,
            'pipeline.js no longer passes the overlay 2D context to the upload')
        assert.match(pipeline,
            /updateTexture: \(texName, canvas, options\) => \{\s*const opts = options && typeof options === 'object' \? options : \{\}\s*const orientation = Object\.hasOwn\(opts, 'orientation'\) && opts\.orientation !== undefined \? opts\.orientation : 'flipY'/,
            'pipeline.js no longer defaults an overlay upload to flipY')
        // A canvas without a rendering context uploads as transparent black,
        // as WebGL2 uploads it.
        assert.match(webgpu, /err\?\.name !== 'OperationError'/,
            'webgpu.js no longer uploads a context-less canvas as transparent black')
        assert.match(webgpu, /this\.device\.queue\.writeTexture\(\s*\{ texture: tex\.handle \}/)
    })

    test('unauthored 3D sampling uses the linear default on WebGPU', () => {
        assert.match(contract,
            /an authored\s+`'nearest'` filter binds the nearest sampler, and everything\s+else — including unauthored 3D — binds the default linear sampler, matching\s+WebGL2's default/,
            'llms-full.txt no longer documents the 3D sampler resolution')
        // The 3D texture record reads its own filter property and defaults to linear, matching WebGL2.
        assert.match(webgpu, /const rawFilter = Object\.hasOwn\(spec, 'filter'\) \? spec\.filter : undefined[\s\S]*?filter: rawFilter \|\| 'linear'/)
        // The render and compute sampler paths both infer from the 3D record.
        assert.match(webgpu,
            /is3D\s+\?\s+\(sampledTexture\.filter === 'nearest' \? 'nearest' : 'default'\)\s+:\s+sampledTexture\?\.cube\s+\?\s+\(sampledTexture\.mipmaps \? 'mipmap' : 'default'\)\s+:\s+inputSamplerDefault/,
            'webgpu.js render-path sampler resolution no longer follows the 3D texture filter')
        assert.match(webgpu,
            /is3D \? \(texRec\.filter === 'linear' \? 'default' : 'nearest'\)/,
            'webgpu.js compute-path sampler resolution no longer follows the 3D texture filter')
    })
})
