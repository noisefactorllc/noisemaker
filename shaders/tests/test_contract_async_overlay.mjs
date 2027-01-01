#!/usr/bin/env node
//
// The AI development contract states four behaviors that only the runtime
// source can confirm: the async `updateTexture()` call coalesces an overlay
// until the next rendered frame or the settling of its `asyncInit` run, a
// `swapGraph()` rebuild parks the accepted graph's texture records and
// framebuffers, WebGL2 flushes an upload made outside a frame and drains the
// queue at 64 MiB, and `Pipeline.render()` calls `backend.abortFrame()` when a
// pass throws. This guard pins each statement to its implementation in both
// directions: the statement must be present in `llms-full.txt`, and the source
// must still implement it. Removing either side turns the JS suite red instead
// of waiting for an audit.
//
// Run: node shaders/tests/test_contract_async_overlay.mjs

import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { Pipeline } from '../src/runtime/pipeline.js'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const read = (relative) => readFileSync(`${repoRoot}/${relative}`, 'utf8')

const contract = read('llms-full.txt')
const pipeline = read('shaders/src/runtime/pipeline.js')
const compiler = read('shaders/src/runtime/compiler.js')
const webgl2 = read('shaders/src/runtime/backends/webgl2.js')

describe('AI development contract tracks the async overlay and swap behaviors', () => {
    test('an async updateTexture call coalesces until a frame or run completion', () => {
        assert.match(contract,
            /it records the run's latest canvas for that graph texture, and the\s+pipeline uploads the recorded overlays once at the start of a rendered frame\s+and once when that `asyncInit` run settles/,
            'llms-full.txt no longer documents async overlay upload coalescing')
        assert.match(contract,
            /A paused or headless host therefore\s+never queues one full-resolution upload per draw/,
            'llms-full.txt no longer states why the coalescing exists')
        // The callback records instead of uploading.
        assert.match(pipeline,
            /this\._pendingAsyncUploads\.set\(texId, \{ nodeId, canvas, generation(?:, orientation)? \}\)/,
            'pipeline.js updateTexture no longer records the overlay for a later upload')
        // The render path uploads the recorded overlays before any pass samples them.
        assert.match(pipeline,
            /this\.backend\.beginFrame\(this\.getFrameState\(\)\)\s*\n\s*try\s*\{\s*\n\s*this\._flushPendingAsyncUploads\(\)/)
        // A run that settles uploads its own overlays.
        assert.match(pipeline, /if \(!cancelled\) this\._flushPendingAsyncUploads\(nodeId, generation\)/,
            'pipeline.js no longer flushes the overlays of a settled run')
        // A cancelled run drops only its own recorded overlays.
        assert.match(pipeline, /this\._pendingAsyncUploads\.delete\(texId\)/)
    })

    test('swapGraph parks the accepted records and retires them on success', () => {
        assert.match(contract,
            /the accepted\s+graph's texture records and framebuffers are parked instead of destroyed, so a\s+refusal returns those handles and their contents; a successful swap retires the\s+parked records/,
            'llms-full.txt no longer documents swapGraph parking and retirement')
        assert.match(compiler,
            /MAP_SET\.call\(parked, texId, \{ record, textureKey, fboKeys \}\)/,
            'compiler.js swapGraph no longer parks the accepted texture record')
        assert.match(compiler,
            /const hasBackendTexturesMap = isNativeMap\(backendTextures\)/,
            'compiler.js swapGraph no longer checks the backend texture map')
        assert.match(compiler,
            /const parked = hasBackendTexturesMap && isNativeSet\(previousTextureIds\) && typeof origDestroyTextureFn === 'function'/,
            'compiler.js swapGraph no longer gates parking on the accepted texture set')
        // Parking replaces destruction for the accepted ids only.
        assert.match(compiler,
            /if \(!SET_HAS\.call\(previousTextureIds, texId\) \|\| MAP_HAS\.call\(parked, texId\)\) \{/,
            'compiler.js swapGraph no longer restricts parking to accepted ids')
    })

    test('WebGL2 flushes an off-frame upload and drains at 64 MiB', () => {
        assert.match(contract,
            /An upload made outside `beginFrame\(\)`\/`endFrame\(\)` flushes the GL command queue,\s+and once cumulative off-frame upload bytes reach 64 MiB it drains the queue\s+synchronously and resets the count/,
            'llms-full.txt no longer documents the off-frame upload flush and drain')
        assert.match(webgl2, /const OFF_FRAME_UPLOAD_DRAIN_BYTES = 64 \* 1024 \* 1024/,
            'webgl2.js no longer defines the 64 MiB off-frame drain threshold')
        assert.match(webgl2,
            /if \(!this\._inFrame\) \{\s*\n\s*this\._offFrameUploadBytes \+= width \* height \* 4/,
            'webgl2.js no longer meters off-frame upload bytes')
        assert.match(webgl2,
            /if \(this\._offFrameUploadBytes >= OFF_FRAME_UPLOAD_DRAIN_BYTES\) \{\s*\n\s*this\._offFrameUploadBytes = 0/,
            'webgl2.js no longer drains and resets at the threshold')
    })

    test('render calls abortFrame when a pass throws before endFrame', () => {
        assert.match(contract,
            /When a pass throws before the frame body reaches\s+`backend\.endFrame\(\)`, the frame's `finally` block calls `backend\.abortFrame\(\)`/,
            'llms-full.txt no longer documents abortFrame on a thrown pass')
        for (const failure of ['pass', 'end']) {
            const error = new Error(failure)
            const calls = []
            const backend = {
                textures: new Map(),
                beginFrame() { calls.push('begin') },
                endFrame() {
                    calls.push('end')
                    throw error
                },
                abortFrame() { calls.push('abort') }
            }
            const renderer = new Pipeline({ passes: [], textures: new Map() }, backend)
            renderer._runFramePasses = () => {
                calls.push('pass')
                renderer._privateFields = { graph: renderer.graph, fields: new Map() }
                if (failure === 'pass') throw error
                return 0
            }
            assert.throws(() => renderer.render(0), (caught) => caught === error)
            assert.deepEqual(calls, failure === 'pass'
                ? ['begin', 'pass', 'abort']
                : ['begin', 'pass', 'end', 'abort'])
            assert.equal(renderer._privateFields, null)
        }
        assert.match(webgl2, /abortFrame\(\) \{/,
            'webgl2.js no longer provides abortFrame')
        // abortFrame clears the in-frame flag and the off-frame upload byte count.
        assert.match(webgl2, /abortFrame\(\) \{[\s\S]{0,400}this\._offFrameUploadBytes = 0/,
            'webgl2.js abortFrame no longer resets the off-frame upload byte count')
    })
})
