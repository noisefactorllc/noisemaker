#!/usr/bin/env node
/**
 * Generate the scene renderer's copy of the shared light shaders.
 *
 * Hub's shaders/shared/ holds the only source: `gi` (gather, filter and
 * upsampling of bounced light) and `emitter` (light from boxes, panels and
 * spheres). `npm run prepare:effects` unpacks it from the Hub commit that
 * hub.json names. This script writes the text without its comments and
 * indentation into shaders/src/rendering/light-kernel.js, because the engine core
 * loads no shader files.
 *
 *   node shaders/scripts/generate-light-kernel.mjs          writes the file
 *   node shaders/scripts/generate-light-kernel.mjs --check  writes nothing, and
 *                                                           fails when the file differs
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const SHARED_DIR = path.join(repoRoot, 'shaders', 'shared')
export const KERNEL_PATH = path.join(repoRoot, 'shaders', 'src', 'rendering', 'light-kernel.js')

const MODULES = Object.freeze([
    ['GI_GLSL', 'gi.glsl'],
    ['GI_WGSL', 'gi.wgsl'],
    ['EMITTER_GLSL', 'emitter.glsl'],
    ['EMITTER_WGSL', 'emitter.wgsl']
])

/** The shader text without comment lines, blank lines and indentation. */
export function stripShaderComments(text, name) {
    const lines = text.split('\n').map(line => line.trim()).filter(line => line !== '' && !line.startsWith('//'))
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
    const text = renderLightKernel()
    const shown = path.relative(repoRoot, KERNEL_PATH)
    if (args[0] === '--check') {
        const current = fs.existsSync(KERNEL_PATH) ? fs.readFileSync(KERNEL_PATH, 'utf8').replace(/\r\n/g, '\n') : null
        if (current !== text) {
            console.error(`${shown} is stale: run node shaders/scripts/generate-light-kernel.mjs`)
            process.exit(1)
        }
        console.log(`${shown} is current`)
    } else {
        fs.writeFileSync(KERNEL_PATH, text)
        console.log(`Wrote ${shown}`)
    }
}
