import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(__dirname, '..')

const modules = [
  'constants.js',
  'simplex.js',
  'value.js',
  'points.js',
  'masks.js',
  'effectsRegistry.js',
  'effects.js',
  'composer.js',
  'palettes.js',
  'presets.js',
  'util.js',
  'oklab.js',
  'glyphs.js',
  'tensor.js',
  'context.js'
]

export function parseBuildArgs(args = []) {
  if (!Array.isArray(args)) {
    throw new TypeError('parseBuildArgs requires an argument array')
  }
  for (let i = 0; i < args.length; i++) {
    if (!Object.hasOwn(args, i) || typeof args[i] !== 'string') {
      throw new TypeError('parseBuildArgs entries must be strings')
    }
  }
  if (args.length > 0) {
    throw new Error(`Unknown argument: ${args[0]}`)
  }
  return {}
}

function statOrNull(targetPath) {
  try {
    return fs.statSync(targetPath)
  } catch {
    return null
  }
}

export function buildModuleBundles(distDir = path.join(repoRoot, 'dist')) {
  if (typeof distDir !== 'string' || !distDir.trim() || distDir.includes('\0')) {
    throw new TypeError('buildModuleBundles requires a non-empty distDir string without NUL bytes')
  }
  const distStat = statOrNull(distDir)
  if (distStat && !distStat.isDirectory()) {
    throw new Error(`buildModuleBundles distDir exists and is not a directory: ${distDir}`)
  }
  const esmPath = path.join(distDir, 'noisemaker.mjs')
  const umdPath = path.join(distDir, 'noisemaker.umd.js')
  for (const outPath of [esmPath, umdPath]) {
    const outStat = statOrNull(outPath)
    if (outStat && outStat.isDirectory()) {
      throw new Error(`buildModuleBundles output path must not be a directory: ${outPath}`)
    }
  }
  fs.mkdirSync(distDir, { recursive: true })

  // ES module bundle that re-exports individual modules
  const esm = modules.map(m => `export * from '../js/noisemaker/${m}';`).join('\n')
  fs.writeFileSync(esmPath, esm)

  // UMD wrapper that dynamically imports the ES module
  const umd = `(function(root, factory){\n` +
  `  if (typeof module === 'object' && module.exports) {\n` +
  `    module.exports = factory();\n` +
  `  } else {\n` +
  `    root.Noisemaker = factory();\n` +
  `  }\n` +
  `}(this, function(){\n` +
  `  return import('./noisemaker.mjs');\n` +
  `}));\n`
  fs.writeFileSync(umdPath, umd)

  console.log('Built ES module and UMD bundles to dist/')
}

export function isDirectEntry(argv1 = process.argv[1]) {
  if (typeof argv1 !== 'string' || !argv1) return false
  try {
    return fs.realpathSync(argv1) === fs.realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isDirectEntry()) {
  try {
    parseBuildArgs(process.argv.slice(2))
  } catch (err) {
    console.error(err?.message || String(err))
    process.exit(2)
  }
  buildModuleBundles()
}
