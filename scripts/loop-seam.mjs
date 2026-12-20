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

function formatDiagnostic(value) {
    if (typeof value === 'symbol') return Symbol.prototype.toString.call(value)
    if (typeof value === 'bigint') return `${value}n`
    try {
        return String(value)
    } catch {
        try {
            return Object.prototype.toString.call(value)
        } catch {
            return '[unformattable]'
        }
    }
}

function extractErrorMessage(error) {
    if (error && (typeof error === 'object' || typeof error === 'function')) {
        try {
            if (typeof error.message === 'string' && error.message) return error.message
        } catch {
            // Fall through to safe diagnostic formatting.
        }
    }
    return formatDiagnostic(error)
}

export function parseSize(text) {
    if (typeof text !== 'string') throw new TypeError('--size must be a string')
    const match = /^(\d+)x(\d+)$/.exec(text)
    if (!match) throw new Error(`--size must be <width>x<height>, not ${text}`)
    const width = Number(match[1])
    const height = Number(match[2])
    if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1) {
        throw new Error(`--size dimensions must be positive integers, not ${text}`)
    }
    if (width > Math.floor(Number.MAX_SAFE_INTEGER / 4) || height > Math.floor(Number.MAX_SAFE_INTEGER / 4 / width)) {
        throw new Error(`--size dimensions exceed safe RGBA byte size, not ${text}`)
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
    for (let i = 0; i < args.length; i++) {
        if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
            throw new TypeError('parseLoopSeamArgs entries must be strings')
        }
    }
    const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
            backend: { type: 'string', multiple: true },
            size: { type: 'string', multiple: true },
            frames: { type: 'string', multiple: true },
            'warmup-loops': { type: 'string', multiple: true },
            out: { type: 'string', multiple: true },
        },
    })
    for (const flag of ['backend', 'size', 'frames', 'warmup-loops', 'out']) {
        if (values[flag] && values[flag].length > 1) {
            throw new Error(`--${flag} may only be passed once`)
        }
    }
    const backend = values.backend?.[0] ?? 'both'
    const size = values.size?.[0] ?? `${DEFAULT_SIZE.width}x${DEFAULT_SIZE.height}`
    const frames = values.frames?.[0] ?? String(DEFAULT_FRAMES)
    const warmupLoops = values['warmup-loops']?.[0] ?? '0'
    const out = values.out?.[0]
    if (positionals.length !== 1 || !positionals[0].trim()) throw new Error(USAGE)
    if (positionals[0].includes('\0')) {
        throw new Error('program path must not contain NUL bytes')
    }
    if (!VALID_BACKENDS.has(backend)) {
        throw new Error(`--backend must be webgl2, webgpu or both, not ${backend}`)
    }
    if (out !== undefined && (!out.trim() || out.startsWith('-'))) {
        throw new Error('--out requires a directory path')
    }
    if (out !== undefined && out.includes('\0')) {
        throw new Error('--out path must not contain NUL bytes')
    }
    const parsedSize = parseSize(size)
    const parsedFrames = parseInteger('frames', frames, 1)
    const parsedWarmupLoops = parseInteger('warmup-loops', warmupLoops, 0)
    if (parsedWarmupLoops + 1 > Math.floor(Number.MAX_SAFE_INTEGER / parsedFrames)) {
        throw new Error(`--frames and --warmup-loops exceed safe integer range: (${parsedWarmupLoops} + 1) * ${parsedFrames}`)
    }
    return {
        programPath: positionals[0],
        backend,
        ...parsedSize,
        frames: parsedFrames,
        warmupLoops: parsedWarmupLoops,
        out,
    }
}

export async function assertLoopSeamPaths(programPath, outPath) {
    if (typeof programPath !== 'string' || !programPath.trim() || programPath.includes('\0')) {
        throw new TypeError('program path must be a non-empty string without NUL bytes')
    }
    let programStat
    try {
        programStat = await fs.stat(programPath)
    } catch {
        programStat = null
    }
    if (!programStat || !programStat.isFile()) {
        throw new Error(`program path must be a regular file: ${programPath}`)
    }
    if (outPath !== undefined) {
        if (typeof outPath !== 'string' || !outPath.trim() || outPath.includes('\0')) {
            throw new TypeError('--out path must be a non-empty string without NUL bytes')
        }
        let outStat
        try {
            outStat = await fs.stat(outPath)
        } catch {
            outStat = null
        }
        if (outStat && !outStat.isDirectory()) {
            throw new Error(`--out path exists and is not a directory: ${outPath}`)
        }
    }
}

async function main() {
    try {
        const parsed = parseLoopSeamArgs(process.argv.slice(2))
        await assertLoopSeamPaths(parsed.programPath, parsed.out)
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
        process.stderr.write(`loop-seam: ${extractErrorMessage(error)}\n`)
        process.exitCode = 1
    }
}

export function isDirectEntry(argv1 = process.argv[1]) {
    if (typeof argv1 !== 'string' || !argv1 || argv1.includes('\0')) return false
    try {
        return realpathSync(argv1) === realpathSync(fileURLToPath(import.meta.url))
    } catch {
        return false
    }
}

if (isDirectEntry()) {
    await main()
}
