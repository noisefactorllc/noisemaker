#!/usr/bin/env node
/**
 * Build Noisemaker Shader core bundle with esbuild.
 *
 * Produces a core runtime bundle with shared data (palettes, etc.) inlined.
 *
 * Output structure:
 *   dist/shaders/
 *     noisemaker-shaders-core.esm.js       - Core runtime + UI libraries (ESM)
 *     noisemaker-shaders-core.esm.min.js   - Core runtime + UI libraries (minified ESM)
 *     noisemaker-shaders-core.min.js       - Core runtime + UI libraries (minified IIFE)
 *     share/meshes/*.obj                   - Shared mesh assets
 *
 * Effect bundles, manifest.json, and string catalogs are built by
 * scripts/bundle-effects.js into dist/effects/.
 *
 * Usage:
 *   node scripts/bundle-shaders.js
 */

import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { build } from 'esbuild'
import { execFileSync } from 'child_process'
export { assertManifestCopyPaths } from './lib/effects-tree.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')
const srcDir = path.join(repoRoot, 'shaders', 'src')
const demoDir = path.join(repoRoot, 'demo', 'shaders', 'lib')
const distDir = path.join(repoRoot, 'dist', 'shaders')

/**
 * Get git hash (first 8 chars) with dirty indicator
 */
function getGitBuildInfo() {
    try {
        const hash = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim().slice(0, 8)
        const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot, encoding: 'utf8' }).trim() !== ''
        return hash + (dirty ? ' (dirty)' : '')
    } catch {
        return 'unknown'
    }
}

/**
 * Calculate relative path from temp dir to target
 */
function relPath(target) {
    const tempDir = path.join(distDir, '.temp')
    return path.relative(tempDir, target).replace(/\\/g, '/')
}

/**
 * Generate the core runtime entry point (includes CanvasRenderer and UI libraries)
 * @param {Function} [pathOf] - The import path of a source file, from where the
 *   module is written; relative to the build's temp directory by default
 */
function hasControlChars(value) {
    for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i)
        if (code <= 0x1f || code === 0x7f) return true
    }
    return false
}

export function generateCoreModule(pathOf = relPath) {
    if (typeof pathOf !== 'function') {
        throw new TypeError('generateCoreModule requires a pathOf function')
    }
    const resolveImport = (target) => {
        const resolved = pathOf(target)
        if (typeof resolved !== 'string' || !resolved.trim() || hasControlChars(resolved)) {
            throw new TypeError('pathOf must return a non-empty import path string without control characters')
        }
        return JSON.stringify(resolved)
    }
    const srcPath = resolveImport(path.join(srcDir, 'index.js'))
    const demoUiPath = resolveImport(path.join(demoDir, 'demo-ui.js'))
    const programStatePath = resolveImport(path.join(demoDir, 'program-state.js'))
    const emitterPath = resolveImport(path.join(demoDir, 'emitter.js'))
    const dslUtilsPath = resolveImport(path.join(demoDir, 'dsl-utils.js'))
    const effectSelectPath = resolveImport(path.join(demoDir, 'effect-select.js'))
    const toggleSwitchPath = resolveImport(path.join(demoDir, 'toggle-switch.js'))
    return `
// Noisemaker Shader Runtime - Core Module
// Includes: Core runtime + CanvasRenderer + UIController + ProgramState + EffectSelect + ToggleSwitch

// Core runtime exports
export * from ${srcPath};

// Demo UI exports
export * from ${demoUiPath};

// ProgramState and supporting utilities
export { ProgramState } from ${programStatePath};
export { Emitter } from ${emitterPath};
export { extractEffectsFromDsl } from ${dslUtilsPath};

// UI components
export { EffectSelect } from ${effectSelectPath};
export { ToggleSwitch } from ${toggleSwitchPath};
`
}

/**
 * Build the core runtime bundle (includes all UI libraries)
 */
async function buildCoreBundle() {
    const tempDir = path.join(distDir, '.temp')
    fs.mkdirSync(tempDir, { recursive: true })

    const tempFile = path.join(tempDir, 'core.js')
    fs.writeFileSync(tempFile, generateCoreModule())

    const banner = `/**
 * Noisemaker Shaders - Core Runtime
 * Includes: CanvasRenderer + UIController + EffectSelect
 * Copyright (c) 2017-${new Date().getFullYear()} Noise Factor LLC. https://noisefactor.io/
 * SPDX-License-Identifier: MIT
 * Build: ${getGitBuildInfo()}
 * Date: ${new Date().toISOString()}
 */`

    const sharedOptions = {
        entryPoints: [tempFile],
        bundle: true,
        platform: 'browser',
        target: ['es2020'],
        legalComments: 'none',
        logLevel: 'warning',
    }

    // ESM build
    await build({
        ...sharedOptions,
        format: 'esm',
        outfile: path.join(distDir, 'noisemaker-shaders-core.esm.js'),
        minify: false,
        banner: { js: banner },
    })

    // Minified ESM build
    await build({
        ...sharedOptions,
        format: 'esm',
        outfile: path.join(distDir, 'noisemaker-shaders-core.esm.min.js'),
        minify: true,
        banner: { js: banner },
    })

    // Minified IIFE build
    await build({
        ...sharedOptions,
        format: 'iife',
        globalName: 'NoisemakerShadersCore',
        outfile: path.join(distDir, 'noisemaker-shaders-core.min.js'),
        minify: true,
        banner: { js: banner },
    })

    console.log('  ✓ core (runtime + CanvasRenderer + UIController + ProgramState + EffectSelect)')
}

/**
 * Clean up temp files
 */
function cleanup() {
    const tempDir = path.join(distDir, '.temp')
    if (fs.existsSync(tempDir)) {
        fs.rmSync(tempDir, { recursive: true })
    }
}

export function parseBundleShadersArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseBundleShadersArgs requires an argument array')
    }
    let minifyShaders = false
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseBundleShadersArgs entries must be strings')
        }
        const arg = args[i]
        if (arg === '--minify-shaders') {
            if (minifyShaders) {
                throw new Error('Duplicate argument: --minify-shaders')
            }
            minifyShaders = true
        } else {
            throw new Error(`Unknown argument: ${arg}`)
        }
    }
    return { minifyShaders }
}

/**
 * Main entry point
 */
async function main() {
    try {
        const { minifyShaders } = parseBundleShadersArgs(process.argv.slice(2))
        if (minifyShaders) {
            throw new Error('The core bundle contains no effect shaders. Use node scripts/bundle-effects.js --minify-shaders.')
        }
    } catch (err) {
        console.error(err?.message || String(err))
        process.exit(2)
    }

    console.log('Bundling Noisemaker Shaders engine runtime with esbuild...')

    // Ensure output directory exists
    fs.mkdirSync(distDir, { recursive: true })

    try {
        // Build core runtime (includes all UI libraries)
        console.log('\nBuilding core runtime...')
        await buildCoreBundle()

        // Copy mesh OBJ files into dist/shaders/ so they deploy with the existing rsync
        const meshSrcDir = path.join(repoRoot, 'share', 'meshes')
        const meshDestDir = path.join(distDir, 'share', 'meshes')
        if (fs.existsSync(meshSrcDir)) {
            fs.mkdirSync(meshDestDir, { recursive: true })
            const objFiles = fs.readdirSync(meshSrcDir).filter(f => f.endsWith('.obj'))
            for (const f of objFiles) {
                fs.copyFileSync(path.join(meshSrcDir, f), path.join(meshDestDir, f))
            }
            console.log(`  ✓ ${objFiles.length} mesh OBJ files copied to dist/shaders/share/meshes/`)
        }

        console.log('\n✓ Shader engine bundle written to dist/shaders/')

        // List output files
        const outputs = fs.readdirSync(distDir)
            .filter(f => f.endsWith('.js'))
            .sort()
        for (const f of outputs) {
            const stats = fs.statSync(path.join(distDir, f))
            const sizeKb = (stats.size / 1024).toFixed(1)
            console.log(`  - ${f} (${sizeKb} KB)`)
        }
    } finally {
        cleanup()
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

// Build only when run as a script, so that a test can read the core module.
if (isDirectEntry()) {
    main().catch((err) => {
        console.error(err)
        cleanup()
        process.exit(1)
    })
}
