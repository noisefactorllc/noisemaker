import assert from 'assert'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { PNG } from 'pngjs'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const cliPath = path.resolve(__dirname, '../js/bin/noisemaker-js')
const outputPath = path.resolve(__dirname, 'tmp-cli-output.png')
const applyInputPath = path.resolve(__dirname, 'tmp-cli-input.png')
const applyOutputPath = path.resolve(__dirname, 'tmp-cli-apply-output.png')

for (const file of [outputPath, applyInputPath, applyOutputPath]) {
  try {
    fs.unlinkSync(file)
  } catch (_) {
    /* ignore */
  }
}

const listGenerate = spawnSync('node', [cliPath, 'generate', '--help-presets'], {
  encoding: 'utf8',
})

if (listGenerate.status !== 0) {
  const stderr = listGenerate.stderr ? `\n${listGenerate.stderr}` : ''
  const stdout = listGenerate.stdout ? `\n${listGenerate.stdout}` : ''
  throw new Error(`CLI help-presets generate exited with status ${listGenerate.status}${stderr}${stdout}`)
}

assert.ok(listGenerate.stdout.includes('Available generator presets:'), 'Missing generator preset list header')

const listApply = spawnSync('node', [cliPath, 'apply', '--help-presets'], {
  encoding: 'utf8',
})

if (listApply.status !== 0) {
  const stderr = listApply.stderr ? `\n${listApply.stderr}` : ''
  const stdout = listApply.stdout ? `\n${listApply.stdout}` : ''
  throw new Error(`CLI help-presets apply exited with status ${listApply.status}${stderr}${stdout}`)
}

assert.ok(listApply.stdout.includes('Available effect presets:'), 'Missing effect preset list header')

const result = spawnSync('node', [cliPath, 'generate', 'basic', '--filename', outputPath, '--width', '32', '--height', '32', '--seed', '1'], {
  encoding: 'utf8',
})

if (result.status !== 0) {
  const stderr = result.stderr ? `\n${result.stderr}` : ''
  const stdout = result.stdout ? `\n${result.stdout}` : ''
  throw new Error(`CLI exited with status ${result.status}${stderr}${stdout}`)
}

assert.ok(fs.existsSync(outputPath), 'Output file was not created')
const stats = fs.statSync(outputPath)
assert.ok(stats.size > 0, 'Output file is empty')
const plainImage = fs.readFileSync(outputPath)

fs.unlinkSync(outputPath)

// --debug-print and --debug-out report the preset and still write the image
// that the same command writes without them.
const debugOutPath = path.resolve(__dirname, 'tmp-cli-debug.txt')
for (const debugArgs of [['--debug-print'], ['--debug-out', debugOutPath]]) {
  const debugResult = spawnSync('node', [cliPath, 'generate', 'basic', '--filename', outputPath, '--width', '32', '--height', '32', '--seed', '1', ...debugArgs], {
    encoding: 'utf8',
  })
  if (debugResult.status !== 0) {
    throw new Error(`CLI ${debugArgs[0]} exited with status ${debugResult.status}\n${debugResult.stderr}${debugResult.stdout}`)
  }
  const debugText = debugArgs[0] === '--debug-print' ? debugResult.stdout : fs.readFileSync(debugOutPath, 'utf8')
  assert.ok(debugText.includes('Lineage (by newest):'), `${debugArgs[0]} wrote no preset lineage`)
  const debugImage = PNG.sync.read(fs.readFileSync(outputPath))
  assert.strictEqual(debugImage.width, 32, `${debugArgs[0]} image width`)
  assert.strictEqual(debugImage.height, 32, `${debugArgs[0]} image height`)
  assert.ok(fs.readFileSync(outputPath).equals(plainImage), `${debugArgs[0]} changed the image`)
  fs.unlinkSync(outputPath)
}
fs.unlinkSync(debugOutPath)

const png = new PNG({ width: 8, height: 8 })
for (let y = 0; y < png.height; y += 1) {
  for (let x = 0; x < png.width; x += 1) {
    const idx = (y * png.width + x) * 4
    png.data[idx] = x * 32
    png.data[idx + 1] = y * 32
    png.data[idx + 2] = 128
    png.data[idx + 3] = 255
  }
}
const inputBuffer = PNG.sync.write(png)
fs.writeFileSync(applyInputPath, inputBuffer)

const applyResult = spawnSync('node', [cliPath, 'apply', 'aberration', applyInputPath, '--filename', applyOutputPath, '--seed', '1', '--no-resize'], {
  encoding: 'utf8',
})

if (applyResult.status !== 0) {
  const stderr = applyResult.stderr ? `\n${applyResult.stderr}` : ''
  const stdout = applyResult.stdout ? `\n${applyResult.stdout}` : ''
  throw new Error(`CLI apply exited with status ${applyResult.status}${stderr}${stdout}`)
}

assert.ok(fs.existsSync(applyOutputPath), 'Apply output file was not created')
const applyStats = fs.statSync(applyOutputPath)
assert.ok(applyStats.size > 0, 'Apply output file is empty')

// --seed 0 is a seed like any other, so two runs write the same image.
for (const command of [
  ['generate', 'basic', '--width', '32', '--height', '32'],
  ['apply', 'posterize', applyInputPath, '--no-resize'],
]) {
  const images = []
  for (let run = 0; run < 2; run += 1) {
    const seedResult = spawnSync('node', [cliPath, ...command, '--seed', '0', '--filename', applyOutputPath], {
      encoding: 'utf8',
    })
    if (seedResult.status !== 0) {
      throw new Error(`CLI ${command[0]} --seed 0 exited with status ${seedResult.status}\n${seedResult.stderr}${seedResult.stdout}`)
    }
    images.push(fs.readFileSync(applyOutputPath))
  }
  assert.ok(images[0].equals(images[1]), `${command[0]} --seed 0 wrote different images`)
}

fs.unlinkSync(applyInputPath)
fs.unlinkSync(applyOutputPath)

// Cross-surface major-2 version agreement. Every declared version is parsed
// from in-memory text: pyproject.toml, package.json, noisemaker/__init__.py
// and js/bin/noisemaker-js must all declare the same major-2 version, and
// `node js/bin/noisemaker-js --version` must report it. The validators below
// throw on any 1.x drift, cross-surface disagreement or missing declaration,
// so a merge from main that leaves a 1.x version on any surface fails here
// without needing Python or TensorFlow.
function assertMajorTwoVersion(value, description) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${description} declares no version`)
  }
  if (!/^2\.\d/.test(value)) {
    throw new Error(`${description} declares the non-major-2 version '${value}'`)
  }
  return value
}

function extractDeclaredVersion(text, pattern, description) {
  const match = text.match(pattern)
  return assertMajorTwoVersion(match ? match[1] : undefined, description)
}

function parsePackageJsonVersion(text) {
  const parsed = JSON.parse(text)
  return assertMajorTwoVersion(parsed.version, 'package.json')
}

function assertVersionAgreement(surfaces) {
  const pyprojectVersion = extractDeclaredVersion(surfaces.pyprojectToml, /^version\s*=\s*"([^"]*)"/m, 'pyproject.toml')
  const packageJsonVersion = parsePackageJsonVersion(surfaces.packageJson)
  const initPyVersion = extractDeclaredVersion(surfaces.initPy, /^__version__\s*=\s*"([^"]*)"/m, 'noisemaker/__init__.py')
  const cliVersion = extractDeclaredVersion(surfaces.cliSource, /^const VERSION\s*=\s*'([^']*)';/m, 'js/bin/noisemaker-js')
  const declared = { pyprojectVersion, packageJsonVersion, initPyVersion, cliVersion }
  for (const surface of Object.keys(declared)) {
    assert.strictEqual(declared[surface], pyprojectVersion, `${surface} version ${declared[surface]} disagrees with pyproject.toml version ${pyprojectVersion}`)
  }
  return declared
}

function assertCliVersionOutput(stdout, expectedVersion) {
  const expected = `noisemaker-js, version ${expectedVersion}\n`
  if (stdout !== expected) {
    throw new Error(`CLI --version wrote ${JSON.stringify(stdout)} instead of ${JSON.stringify(expected)}`)
  }
}

function assertValidatorThrows(fn, description) {
  let threw = false
  try {
    fn()
  } catch (_) {
    threw = true
  }
  assert.ok(threw, `version validator accepted ${description}`)
}

const intactSurfaces = {
  pyprojectToml: fs.readFileSync(path.resolve(__dirname, '../pyproject.toml'), 'utf8'),
  packageJson: fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8'),
  initPy: fs.readFileSync(path.resolve(__dirname, '../noisemaker/__init__.py'), 'utf8'),
  cliSource: fs.readFileSync(cliPath, 'utf8'),
}

const agreed = assertVersionAgreement(intactSurfaces)

// Negative assertions run on mutated in-memory text only: no tracked file is
// touched and no temporary file is written.
assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  pyprojectToml: intactSurfaces.pyprojectToml.replace(/^version\s*=\s*"[^"]*"/m, 'version = "1.5"'),
}), 'a 1.x version in pyproject.toml')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  packageJson: JSON.stringify({ ...JSON.parse(intactSurfaces.packageJson), version: '2.999' }),
}), 'a version mismatch in package.json')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  initPy: intactSurfaces.initPy.replace(/^__version__\s*=\s*"[^"]*"/m, '__version__ = "1.5"'),
}), 'a stale 1.x __version__ in noisemaker/__init__.py')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  cliSource: intactSurfaces.cliSource.replace(/^const VERSION\s*=\s*'[^']*';/m, "const VERSION = '1.5';"),
}), 'a stale 1.x const VERSION in js/bin/noisemaker-js')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  cliSource: intactSurfaces.cliSource.replace(/^const VERSION\s*=\s*'[^']*';\n/m, ''),
}), 'a missing const VERSION declaration in js/bin/noisemaker-js')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  pyprojectToml: intactSurfaces.pyprojectToml.replace(/^version\s*=\s*"[^"]*"\n/m, ''),
}), 'a missing version declaration in pyproject.toml')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  packageJson: JSON.stringify({ ...JSON.parse(intactSurfaces.packageJson), version: undefined }),
}), 'a missing version declaration in package.json')

assertValidatorThrows(() => assertVersionAgreement({
  ...intactSurfaces,
  initPy: intactSurfaces.initPy.replace(/^__version__\s*=\s*"[^"]*"\n/m, ''),
}), 'a missing __version__ declaration in noisemaker/__init__.py')

assertValidatorThrows(() => assertCliVersionOutput(`noisemaker-js, version 1.5\n`, agreed.cliVersion), 'mismatched CLI --version stdout')

const versionResult = spawnSync('node', [cliPath, '--version'], {
  encoding: 'utf8',
})

if (versionResult.status !== 0) {
  throw new Error(`CLI --version exited with status ${versionResult.status}\n${versionResult.stderr}${versionResult.stdout}`)
}

assert.strictEqual(versionResult.stderr, '', 'CLI --version wrote to stderr')
assertCliVersionOutput(versionResult.stdout, agreed.cliVersion)

console.log('cli tests passed')
