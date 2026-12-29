#!/usr/bin/env node
/**
 * Generate the scene renderer's module of the shared light shaders.
 *
 * Hub's shaders/shared/ holds the only source: `gi` (gather, filter and
 * upsampling of bounced light) and `emitter` (light from boxes, panels, spheres
 * and rings). The engine core loads no shader files, so it takes the text, without
 * comments and indentation, from shaders/src/rendering/light-kernel.js. Git ignores
 * that file. `npm run prepare:effects` writes it from the Hub commit that hub.json
 * names, and so does a build of the engine core alone.
 *
 *   node shaders/scripts/generate-light-kernel.mjs          writes it from the
 *                                                           unpacked shaders/shared/
 *   node shaders/scripts/generate-light-kernel.mjs --check  writes nothing, and
 *                                                           fails when it differs
 */
import fs from 'node:fs'
import { generatedText } from './script-files.mjs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SHARED_DIR = path.join(repoRoot, 'shaders', 'shared')
export const LIGHT_KERNEL = 'shaders/src/rendering/light-kernel.js'
export const KERNEL_PATH = path.join(repoRoot, LIGHT_KERNEL)

const MODULES = Object.freeze([
    ['GI_GLSL', 'gi.glsl'],
    ['GI_WGSL', 'gi.wgsl'],
    ['EMITTER_GLSL', 'emitter.glsl'],
    ['EMITTER_WGSL', 'emitter.wgsl']
])

/** The shader text without comment lines, blank lines and indentation. */
export function stripShaderComments(text, name) {
    if (typeof text !== 'string') throw new TypeError('Shader text must be a string')
    const lines = text.split(/\r\n?|\n/).map(line => line.trim()).filter(line => line !== '' && !line.startsWith('//'))
    const body = `${lines.join('\n')}\n`
    if (/\/\/|\/\*|`|\\|\$\{/.test(body)) {
        throw new Error(`shaders/shared/${name} must hold only full-line comments, and no backtick, backslash or \${`)
    }
    return body
}

export function renderLightKernel(sharedDir = SHARED_DIR) {
    const parts = MODULES.map(([constant, name]) => {
        const file = path.join(sharedDir, name)
        if (!fs.existsSync(file)) {
            throw new Error(`shaders/shared/${name} is missing: run npm run prepare:effects`)
        }
        return `export const ${constant} = \`${stripShaderComments(fs.readFileSync(file, 'utf8'), name)}\`\n`
    })
    return '// Generated from Hub\'s shaders/shared/ by shaders/scripts/generate-light-kernel.mjs.\n' +
        `// Do not edit. The comments and the layout are in the source.\n\n${parts.join('\n')}`
}

/** Write the module where it differs from the shared shaders, whole or not at all. */
export function writeLightKernel(sharedDir = SHARED_DIR, target = KERNEL_PATH) {
    const text = renderLightKernel(sharedDir)
    if (generatedText(target) === text) return
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const next = `${target}.${process.pid}`
    const fd = fs.openSync(next, 'wx')
    try {
        try {
            fs.writeFileSync(fd, text)
        } finally {
            fs.closeSync(fd)
        }
        fs.renameSync(next, target)
    } catch (error) {
        fs.rmSync(next, { force: true })
        throw error
    }
}

function isDirectEntry() {
    const argv1 = process.argv[1]
    if (typeof argv1 !== 'string' || !argv1) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    const args = process.argv.slice(2)
    if (args.length > 1 || (args.length === 1 && args[0] !== '--check')) {
        console.error(`Usage: node shaders/scripts/generate-light-kernel.mjs [--check]`)
        process.exit(2)
    }
    const shown = path.relative(repoRoot, KERNEL_PATH)
    if (args[0] === '--check') {
        const text = renderLightKernel()
        const current = generatedText(KERNEL_PATH)
        if (current !== text) {
            console.error(`${shown} is stale: run npm run prepare:effects`)
            process.exit(1)
        }
        console.log(`${shown} is current`)
    } else {
        writeLightKernel()
        console.log(`Wrote ${shown}`)
    }
}
