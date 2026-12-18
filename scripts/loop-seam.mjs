#!/usr/bin/env node
/**
 * Measure the loop seam of one program: how much its frame at phase 1 differs
 * from its frame at phase 0, on WebGL2 and on WebGPU.
 *
 *   node scripts/loop-seam.mjs <program.dsl> [--backend webgl2|webgpu|both]
 *       [--size <width>x<height>] [--frames <N>] [--warmup-loops <n>] [--out <directory>]
 *
 * It writes one JSON line for the run, then one for each backend. It exits 0
 * when it measures every requested backend, whatever the seam: a check sets
 * its own bound. It exits 1 when the program fails to compile or to render, or
 * when a requested backend is not available, and it names the cause.
 */
import { realpathSync } from 'node:fs'
import fs from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { DEFAULT_FRAMES, DEFAULT_SIZE, measureLoopSeam } from './lib/loop-seam.mjs'

const USAGE = 'Usage: node scripts/loop-seam.mjs <program.dsl> [--backend webgl2|webgpu|both] [--size <width>x<height>] [--frames <N>] [--warmup-loops <n>] [--out <directory>]'
const VALID_BACKENDS = new Set(['webgl2', 'webgpu', 'both'])

export function parseSize(text) {
    if (typeof text !== 'string') throw new TypeError('--size must be a string')
    const match = /^(\d+)x(\d+)$/.exec(text)
    if (!match) throw new Error(`--size must be <width>x<height>, not ${text}`)
    const width = Number(match[1])
    const height = Number(match[2])
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new Error(`--size dimensions must be positive integers, not ${text}`)
    }
    return { width, height }
}

export function parseInteger(name, text, min = 0) {
    if (typeof name !== 'string' || !name.trim()) throw new TypeError('option name must be a non-empty string')
    if (!Number.isSafeInteger(min)) throw new TypeError(`--${name} minimum must be a safe integer`)
    if (typeof text !== 'string') throw new TypeError(`--${name} must be a string`)
    if (!/^\d+$/.test(text)) throw new Error(`--${name} must be a whole number, not ${text}`)
    const value = Number(text)
    if (!Number.isSafeInteger(value) || value < min) {
        throw new Error(`--${name} must be an integer >= ${min}, not ${text}`)
    }
    return value
}

export function parseLoopSeamArgs(args = []) {
    if (!Array.isArray(args)) {
        throw new TypeError('parseLoopSeamArgs requires an argument array')
    }
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            backend: { type: 'string', default: 'both' },
            size: { type: 'string', default: `${DEFAULT_SIZE.width}x${DEFAULT_SIZE.height}` },
            frames: { type: 'string', default: String(DEFAULT_FRAMES) },
            'warmup-loops': { type: 'string', default: '0' },
            out: { type: 'string' },
        },
    })
    if (positionals.length !== 1 || !positionals[0].trim()) throw new Error(USAGE)
    if (!VALID_BACKENDS.has(values.backend)) {
        throw new Error(`--backend must be webgl2, webgpu or both, not ${values.backend}`)
    }
    if (values.out !== undefined && (!values.out.trim() || values.out.startsWith('-'))) {
        throw new Error('--out requires a directory path')
    }
    return {
        programPath: positionals[0],
        backend: values.backend,
        ...parseSize(values.size),
        frames: parseInteger('frames', values.frames, 1),
        warmupLoops: parseInteger('warmup-loops', values['warmup-loops'], 0),
        out: values.out,
    }
}

async function main() {
    try {
        const parsed = parseLoopSeamArgs(process.argv.slice(2))
        const dsl = await fs.readFile(parsed.programPath, 'utf8')
        const { run, backends } = await measureLoopSeam(dsl, {
            backend: parsed.backend,
            width: parsed.width,
            height: parsed.height,
            frames: parsed.frames,
            warmupLoops: parsed.warmupLoops,
            out: parsed.out,
        })
        for (const line of [run, ...backends]) process.stdout.write(`${JSON.stringify(line)}\n`)
    } catch (error) {
        process.stderr.write(`loop-seam: ${error?.message || String(error)}\n`)
        process.exitCode = 1
    }
}

function isDirectEntry(argv1 = process.argv[1]) {
    if (!argv1) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await main()
}
