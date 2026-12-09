import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const workflow = name => readFileSync(new URL(`../.github/workflows/${name}.yml`, import.meta.url), 'utf8')
const pushBlock = text => text.match(/\n {2}push:\n([\s\S]*?)(?=\n {2}[a-z_]+:|\npermissions:|\njobs:)/)?.[1] ?? ''
const jobBlock = (text, name) => text.match(new RegExp(`\\n  ${name}:\\n([\\s\\S]*?)(?=\\n  [A-Za-z_][A-Za-z0-9_-]*:|$)`))?.[1] ?? ''

// The workflow contract of the 2.x line: what a 2.x push, tag or dispatch can run, and what it
// can never reach. Every file in the directory is read, so a new workflow is inside the contract.
const workflowsDir = new URL('../.github/workflows/', import.meta.url)
const workflowFiles = () => readdirSync(workflowsDir).filter(file => /\.ya?ml$/.test(file)).sort()
const workflowFile = file => readFileSync(new URL(file, workflowsDir), 'utf8')
const jobNames = text => [...(text.match(/\njobs:\n([\s\S]*)$/)?.[1] ?? '').matchAll(/^ {2}([A-Za-z_][A-Za-z0-9_-]*):$/gm)].map(match => match[1])
const stepNames = block => [...block.matchAll(/\n {4}- name: ([^\n]+)/g)].map(match => match[1])
const MAIN_ONLY = /github\.ref == 'refs\/heads\/main'/
// Minting a token for the release repository, or naming one of its release workflows.
const RELEASE_REFERENCE = /\bsecrets\s*\.\s*(RELEASE_REPOSITORY|LIBRARY_RELEASE_WORKFLOW|STATIC_SITE_RELEASE_WORKFLOW|EXPORT_KIT_RELEASE_WORKFLOW)\b|library-release\.ya?ml|static-site-release\.ya?ml|export-kit-release/i
const RELEASE_FILES = ['docs-site.yml', 'export-kits.yml', 'shaders-2x.yml', 'shaders.yml', 'site.yml']
// The secrets the workflows read at the 2.x branch point, and no other.
const SECRETS = ['EHSRE_APP_PRIVATE_KEY', 'EXPORT_KIT_RELEASE_WORKFLOW', 'LIBRARY_RELEASE_WORKFLOW', 'NOISEDECK_APP_PRIVATE_KEY',
  'QUEUE_REPOSITORY', 'RELEASE_REPOSITORY', 'STATIC_SITE_RELEASE_WORKFLOW']

test('the JavaScript and Python suites run on 2.x pushes, and the JavaScript builds stay on main', () => {
  for (const name of ['js', 'python']) {
    assert.match(pushBlock(workflow(name)), /branches:\s*\[[^\]]*(?<![\w.-])2\.x(?![\w.-])[^\]]*\]/, `${name} must test 2.x pushes`)
  }
  for (const job of ['build-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows']) {
    assert.match(jobBlock(workflow('js'), job), MAIN_ONLY, `js/${job} must remain restricted to main`)
  }
})

test('shaders.yml is as main has it: its publishing jobs require main', () => {
  for (const job of ['bundle', 'deploy-site', 'deploy-shaders']) {
    assert.match(jobBlock(workflow('shaders'), job), MAIN_ONLY, `shaders/${job} must remain restricted to main`)
  }
  const branches = pushBlock(workflow('shaders')).match(/branches:\s*\[([^\]]*)\]/)?.[1].split(',').map(value => value.trim()) ?? []
  assert.ok(branches.length > 0 && branches.every(value => ['main', 'scene-graph'].includes(value)), `shaders.yml takes pushes only from main: ${branches}`)
})

test('the GPU job checks the pixel pins on every push it runs for', () => {
  const step = jobBlock(workflow('shaders'), 'gpu').match(/\n {4}- name: Verify pixel pins on both GPU backends\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(step, /run: npm run test:shaders:pins/)
  assert.doesNotMatch(step, /\bif:/, 'the pins step must not be limited to one branch')
})

test('the GPU job runs the scene suite on every push it runs for', () => {
  const step = jobBlock(workflow('shaders'), 'gpu').match(/\n {4}- name: Verify scenes on both GPU backends\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(step, /run: npm run test:shaders:visual/)
  assert.doesNotMatch(step, /\bif:/, 'the scene step must not be limited to one branch')
})

test('the image, downstream, kit and site workflows take pushes from main only, and the docs from main and 2.x', () => {
  for (const name of ['docker', 'downstream', 'export-kits', 'site']) {
    assert.match(pushBlock(workflow(name)), /branches:\s*\[\s*main\s*\]/, `${name} must remain restricted to main`)
  }
  // The docs site publishes main at its root and 2.x under /2.x/.
  const docs = (pushBlock(workflow('docs-site')).match(/branches:\s*\[([^\]]*)\]/)?.[1] ?? '').split(',').map(name => name.trim()).sort()
  assert.deepEqual(docs, ['2.x', 'main'], 'docs-site takes pushes only from main and 2.x')
})

test('every job that dispatches a release requires main, except the manual prerelease of 2.x, the manual 2.x export kits, and the 2.x docs', () => {
  const dispatching = []
  for (const file of workflowFiles()) {
    const text = workflowFile(file)
    for (const job of jobNames(text)) {
      const block = jobBlock(text, job)
      if (!RELEASE_REFERENCE.test(block)) continue
      dispatching.push(`${file}/${job}`)
      if (file === 'shaders-2x.yml' && job === 'prerelease') {
        assert.match(block, /\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x'\n/, 'the prerelease runs only for a manual dispatch on 2.x')
        assert.doesNotMatch(block, MAIN_ONLY)
      } else if (file === 'export-kits.yml' && job === 'dispatch-2x') {
        assert.match(block, /^ {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x'\n/m, 'the 2.x export-kit dispatch runs only for a manual dispatch on 2.x')
        assert.doesNotMatch(block, MAIN_ONLY)
        assert.doesNotMatch(block, /refs\/heads\/(?!2\.x\b)/, 'the 2.x export-kit dispatch names no branch ref but 2.x')
        assert.match(block, /-f series=2\.0/, 'the 2.x export-kit dispatch targets series 2.0 only')
        assert.match(block, /-f engine_version="\$ENGINE_VERSION"/, 'the 2.x export-kit dispatch passes an explicit 2.x engine version')
        assert.match(block, /actions\/workflows\/shaders-2x\.yml\/runs\?head_sha=/, 'the 2.x export-kit dispatch requires a passed shaders-2x.yml run for the commit')
      } else if (file === 'docs-site.yml' && job === 'dispatch-release') {
        // A 2.x push releases the 2.x docs, which the release puts under /2.x/.
        assert.match(block, /\n {4}if: github\.ref == 'refs\/heads\/main' \|\| github\.ref == 'refs\/heads\/2\.x'\n/, 'the docs dispatch runs only for main and 2.x')
        assert.match(block, /SITE: \$\{\{ github\.ref == 'refs\/heads\/2\.x' && 'noisemaker-docs-2x' \|\| 'noisemaker-docs' \}\}/, 'a 2.x push releases only the 2.x docs')
        assert.doesNotMatch(block, /refs\/heads\/(?!main\b|2\.x\b)/, 'the docs dispatch names no ref but main and 2.x')
      } else {
        assert.match(block, MAIN_ONLY, `${file}/${job} dispatches a release, so it must require main`)
        assert.doesNotMatch(block, /refs\/heads\/(?!main\b)/, `${file}/${job} dispatches a release, so it names no ref but main`)
        const condition = block.match(/^ {4}if: ([^#\n]*)/m)?.[1] ?? ''
        assert.match(condition, MAIN_ONLY, `${file}/${job} requires main in its own condition`)
        assert.doesNotMatch(condition, /\|\||!|ref_name|startsWith|endsWith|contains|format\(/, `${file}/${job} cannot widen its condition beyond main`)
      }
    }
  }
  assert.deepEqual(dispatching.sort(), ['docs-site.yml/dispatch-release', 'export-kits.yml/dispatch', 'export-kits.yml/dispatch-2x',
    'shaders-2x.yml/prerelease', 'shaders.yml/deploy-shaders', 'shaders.yml/deploy-site', 'site.yml/dispatch-release'])
})

test('export-kit configs on 2.x declare series 2.0 with cdn engine source', () => {
  for (const kit of ['webgl2', 'webgpu']) {
    const cfg = JSON.parse(readFileSync(new URL(`../export-kit/${kit}/kit.config.json`, import.meta.url), 'utf8'))
    assert.equal(cfg.id, kit)
    assert.equal(cfg.series, '2.0')
    assert.equal(cfg.engineSource, 'cdn')
  }
})

test('no other workflow mints a token for the release repository or names a release workflow', () => {
  for (const file of workflowFiles()) {
    if (!RELEASE_FILES.includes(file)) assert.doesNotMatch(workflowFile(file), RELEASE_REFERENCE, `${file} must not reach the release repository`)
  }
})

test('the workflows read only the known secrets, each by its name', () => {
  for (const file of workflowFiles()) {
    const text = workflowFile(file)
    assert.doesNotMatch(text, /toJSON\(\s*secrets\s*\)|\bsecrets\s*\[|\bsecrets\s*\.\s*\*|\bsecrets\s*:\s*inherit/i, `${file} must name each secret it reads`)
    assert.doesNotMatch(text, /(?:^|[\s[{,])[&*][A-Za-z0-9_][\w.-]*(?=[\s\]},]|$)/m, `${file} uses no YAML anchor or alias, so each job is read as written`)
    assert.doesNotMatch(text, /\bactions\s*:\s*write\b|permission-actions\s*:\s*write/, `${file} cannot dispatch a workflow with its own token`)
    for (const [, name] of text.matchAll(/\bsecrets\s*\.\s*([A-Za-z0-9_]+)/gi)) assert.ok(SECRETS.includes(name.toUpperCase()), `${file} reads secrets.${name}, which is not on the list`)
  }
})

test('the version metadata on 2.x is of major 2', () => {
  const pyproject = readFileSync(new URL('../pyproject.toml', import.meta.url), 'utf8').match(/^version = "([^"]+)"/m)?.[1] ?? ''
  assert.match(pyproject, /^2\.\d/, 'the release reads the series from pyproject.toml')
  assert.match(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version, /^2\.\d/)
})

test('shaders-2x.yml runs this test for every workflow change, on 2.x pushes and manual dispatches only', () => {
  const text = workflow('shaders-2x')
  const contract = jobBlock(text, 'test').match(/\n {4}- name: Verify the workflow contract of the 2\.x line\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(contract, /^ {6}run: node --test test\/scene-graph-ci\.test\.js$/m)
  assert.doesNotMatch(contract, /^ {6}(if|continue-on-error):/m, 'the contract step cannot be skipped')
  assert.doesNotMatch(text, /continue-on-error:/, 'no job or step of shaders-2x.yml may fail and let the run succeed')
  const push = pushBlock(text)
  assert.match(push, /branches:\s*\[\s*2\.x\s*\]/)
  assert.match(push, /\n {6}- '\.github\/workflows\/\*\*'(\n|$)/)
  assert.match(text, /\n {2}workflow_dispatch:\n {4}inputs:\n {6}sha:\n/)
  assert.deepEqual([...(text.match(/\non:\n([\s\S]*?)\npermissions:/)?.[1] ?? '').matchAll(/^ {2}([a-z_]+):$/gm)].map(match => match[1]), ['push', 'workflow_dispatch'])
  // Top-level concurrency replaces queued waiting runs for the same event and
  // ref while letting an in-progress run finish and keeping manual prerelease
  // dispatches separate from pushes.
  const header = text.slice(0, text.indexOf('\njobs:\n'))
  const concurrency = header.match(/(?:^|\n)concurrency:\n((?: {2}[^\n]*(?:\n|$))+)/)?.[1] ?? ''
  assert.match(concurrency, /^ {2}group: shaders-2x-\$\{\{ github\.event_name \}\}-\$\{\{ github\.ref \}\}$/m,
    'shaders-2x.yml must declare top-level concurrency group keyed by event_name and ref')
  assert.match(concurrency, /^ {2}cancel-in-progress: false$/m,
    'shaders-2x.yml must set cancel-in-progress: false so running runs finish and waiting runs are replaced')
  assert.doesNotMatch(text.slice(text.indexOf('\njobs:\n')), /^ {4}concurrency:/m,
    'shaders-2x.yml concurrency must stay workflow-level without job-level overrides')
  assert.doesNotMatch(text, /STATIC_SITE_RELEASE_WORKFLOW|EXPORT_KIT_RELEASE_WORKFLOW|QUEUE_REPOSITORY|-f site=|\/dispatches\b/,
    'shaders-2x.yml dispatches no site, docs, export-kit or downstream release')
  const prerelease = jobBlock(text, 'prerelease')
  assert.match(prerelease, /\n {4}needs: \[bundle, gpu-bundles, gpu-pragma-p3, docs\]\n/, 'no prerelease without bundle and full pragma parity checks')
  // The bundle contract on the dist/ the bundle job builds, and its render
  // from the artifact on each GPU backend.
  assert.match(jobBlock(text, 'bundle'), /\n {6}run: node --test shaders\/tests\/test_portable_bundle_compat\.mjs\n/)
  const gpuBundles = jobBlock(text, 'gpu-bundles')
  assert.match(gpuBundles, /\n {4}needs: bundle\n/)
  assert.match(gpuBundles, /\n {4}if: github\.ref == 'refs\/heads\/2\.x'\n/, 'gpu-bundles runs for 2.x only, as the gpu job does')
  assert.match(gpuBundles, /\n {6}group: noisemaker-gpu\n/)
  assert.match(gpuBundles, /\n {8}name: noisemaker-shaders\n/)
  for (const backend of ['webgl2', 'webgpu']) {
    assert.match(gpuBundles, new RegExp(`\\n {6}run: node shaders/tests/test_portable_bundle_render\\.mjs --bundles "\\$RUNNER_TEMP/bundles" --backend ${backend}\\n`))
  }
  for (const suite of ['catalog_bundle_render', 'full_catalog', 'delivery_matrix']) {
    assert.match(gpuBundles, new RegExp(`run: node --test --test-concurrency=1 shaders/tests/test_portable_${suite}\\.mjs`))
  }
  assert.match(gpuBundles, /NOISEMAKER_BUNDLES: \$\{\{ runner\.temp \}\}\/bundles/)
  assert.match(gpuBundles, /fetch-depth: 0/, 'the delivery reference must be checked against main ancestry')
  assert.match(gpuBundles, /NOISEMAKER_PORTABLE_REPORT_DIR: \$\{\{ runner\.temp \}\}\/portable-evidence/)
  assert.match(gpuBundles, /name: portable-rendering-evidence/)
  assert.match(gpuBundles, /path: \$\{\{ runner\.temp \}\}\/portable-evidence/)
  assert.match(gpuBundles, /if-no-files-found: error/)
  assert.match(gpuBundles, /timeout-minutes: \$\{\{ github\.event_name == 'workflow_dispatch' && 120 \|\| 20 \}\}/)
  for (const name of ['Render the complete Portable catalog', 'Qualify every supported Portable delivery pairing']) {
    const step = gpuBundles.slice(gpuBundles.indexOf(`    - name: ${name}`)).split(/\n {4}- /)[0]
    assert.match(step, /if: github\.event_name == 'workflow_dispatch'/, `${name} is a dispatch gate`)
  }
  const upload = gpuBundles.slice(gpuBundles.indexOf('    - name: Upload Portable rendering evidence'))
  assert.match(upload, /if: always\(\) && github\.event_name == 'workflow_dispatch'/)
  for (const backend of ['webgl2', 'webgpu']) {
    const pin = gpuBundles.split(/\n {4}- /).find(step => step.includes(`--backend ${backend}`))
    assert.ok(pin, `${backend}: the bundle pin step exists`)
    assert.doesNotMatch(pin, /^ {6}if:/m, `${backend}: bundle pins run on pushes and dispatches`)
  }
  const fast = gpuBundles.slice(gpuBundles.indexOf('    - name: Check presented-frame bundle evidence')).split(/\n {4}- /)[0]
  assert.doesNotMatch(fast, /^ {6}if:/m, 'the fast bundle evidence runs on pushes and dispatches')
  assert.match(prerelease, /\[ "\$NAMED" != "\$GITHUB_SHA" \]/, 'the prerelease refuses a SHA other than the one the run checked out')
  assert.match(prerelease, /refs\/heads\/2\.x \| cut -f1\)\n[\s\S]*\[ "\$head" != "\$GITHUB_SHA" \]/, 'the prerelease refuses a SHA that is not the head of 2.x')
  assert.match(prerelease, /-f line=prerelease/)
})

test('shaders-2x.yml keeps every main shader test across its CPU and GPU jobs', () => {
  const main = workflow('shaders'), line = workflow('shaders-2x')
  for (const job of ['test', 'gpu']) {
    const targets = job === 'gpu' ? ['gpu', 'gpu-linux'] : ['test']
    const ours = targets.flatMap(name => stepNames(jobBlock(line, name)))
    for (const name of stepNames(jobBlock(main, job))) assert.ok(ours.includes(name), `shaders-2x/${job} must run "${name}"`)
    for (const target of targets) {
      assert.doesNotMatch(jobBlock(line, target).replace(/^[\s\S]*?\n {4}steps:\n/, ''), /^ {6}if:/m, `no step of shaders-2x/${target} is conditional`)
    }
  }
  assert.match(jobBlock(line, 'gpu'), /\n {6}group: noisemaker-gpu\n/)
  const pragmaStep = jobBlock(line, 'gpu').match(/\n {4}- name: Verify 1\.x shaders pragma parity on both GPU backends\n([\s\S]*?)(?=\n {4}- name:|$)/)?.[1] ?? ''
  assert.match(pragmaStep, /^ {6}run: npm run test:shaders:pragma:gpu:push$/m)
  assert.doesNotMatch(pragmaStep, /^ {6}(if|continue-on-error):/m)
  const pragmaFull = jobBlock(line, 'gpu-pragma-p3')
  assert.match(pragmaFull, /\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x'\n/)
  assert.match(pragmaFull, /\n {6}group: noisemaker-gpu\n/)
  assert.match(pragmaFull, /\n {6}labels: \[noisemaker-gpu\]\n/)
  assert.match(pragmaFull, /\n {4}timeout-minutes: 90\n/)
  assert.match(pragmaFull, /persist-credentials: false/)
  assert.match(pragmaFull, /run: npm ci --ignore-scripts/)
  assert.match(pragmaFull, /^ {6}run: npm run test:shaders:pragma:gpu$/m)
  assert.doesNotMatch(pragmaFull.replace(/^[\s\S]*?\n {4}steps:\n/, ''), /^ {6}(if|continue-on-error):/m)
})

test('Linux runs the shared GPU contracts while device-specific pins stay on the existing runner', () => {
  const line = workflow('shaders-2x'), linux = jobBlock(line, 'gpu-linux'), apple = jobBlock(line, 'gpu')
  assert.match(linux, /\n {4}if: github\.ref == 'refs\/heads\/2\.x'\n/)
  assert.match(linux, /\n {6}group: noisemaker-linux-gpu\n/)
  assert.match(linux, /\n {6}labels: \[noisemaker-linux-gpu\]\n/)
  assert.match(linux, /\n {6}NOISEMAKER_TEST_GPU: nvidia\n/)
  assert.match(linux, /persist-credentials: false/)
  assert.match(linux, /run: npm ci --ignore-scripts/)
  for (const suite of ['landscape', 'storage-textures']) {
    const command = new RegExp(`^ {6}run: npm run test:shaders:${suite}$`, 'm')
    assert.match(linux, command, `${suite} runs unchanged on Linux`)
    assert.doesNotMatch(apple, command, `${suite} runs once per workflow`)
  }
  for (const suite of ['visual', 'pins', 'portable:gpu']) {
    const command = new RegExp(`^ {6}run: npm run test:shaders:${suite}$`, 'm')
    assert.match(apple, command, `${suite} keeps its current hardware`)
    assert.doesNotMatch(linux, command)
  }
  assert.match(jobBlock(line, 'bundle'), /\n {4}needs: \[test, gpu, gpu-linux\]\n/)
})

test('the 2.x release workflow skips prerelease tags, requires 2.x and never marks a Release Latest', () => {
  const text = workflow('release')
  assert.match(pushBlock(text), /\n {4}tags:\n {6}- 'v\*'\n {6}- '!v\*-pre\.\*'\n/)
  assert.doesNotMatch(pushBlock(text), /branches:/)
  assert.match(jobBlock(text, 'verify-source'), /git merge-base --is-ancestor .*refs\/remotes\/origin\/2\.x/)
  for (const job of ['build-js-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows', 'build-shader-bundle']) {
    assert.match(jobBlock(text, job), /needs:.*verify-source/, `release/${job} must require source verification`)
  }
  const create = text.slice(text.indexOf('gh release create'))
  assert.match(create.slice(0, create.indexOf('\n\n')), /\n {10}--latest=false \\\n/)
})

test('dependabot merges only pull requests', () => {
  assert.match(jobBlock(workflow('dependabot-auto-merge'), 'auto-merge'), /workflow_run\.event == 'pull_request'/)
})

// The 2.x release gate: the verify-source step that requires a passed shaders-2x.yml run on 2.x for the release
// commit, from a push or a dispatch.
// Its own script runs here with stand-ins for git, gh and jq, and a sleep that moves the shell's clock by its argument
// at once. The shell's SECONDS is unset before the script runs, so the stand-in sleep is the only clock the gate
// reads and the number of questions it asks does not depend on how fast the host runs.
// The gh stand-in answers from a fixture of workflow runs, keeps the runs that the query's event names,
// and applies the step's own --jq filter. The jq stand-in evaluates the jq programs the gate and the gh stand-in
// use, so the suite needs no jq binary beyond the dependencies package.json declares. It runs under python3, which
// starts far faster than node: the gate asks its question 41 times, and a node start per question would make the
// suite's runtime depend on the host's process-start cost.
const GATE = 'Require a passed shaders-2x.yml run on 2.x for the release commit'
const gateStep = () => jobBlock(workflow('release'), 'verify-source')
  .match(new RegExp(`\\n {4}- name: ${GATE.replaceAll('.', '\\.')}\\n([\\s\\S]*?)(?=\\n {4}- |\\n {4}#|$)`))?.[1] ?? ''
const gateScript = () => {
  const lines = gateStep().split('\n'), start = lines.findIndex(line => /^ {6}run: \|$/.test(line))
  return start < 0 ? '' : lines.slice(start + 1).filter(line => line.startsWith('        ') || line === '').map(line => line.slice(8)).join('\n')
}
const runGate = (t, fixtures) => {
  const dir = mkdtempSync(join(tmpdir(), 'release-gate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sha = 'b'.repeat(40)
  const tool = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755) }
  tool('git', '[ "$1" = rev-parse ] && [ "$2" = "$GITHUB_SHA^{commit}" ] && { echo "$GITHUB_SHA"; exit 0; }\nexit 2')
  // jq stand-in: evaluates exactly the jq programs the gate script and the gh stand-in
  // run, and refuses anything else. It runs under python3 so that the gate's 41 questions
  // stay cheap; the suite needs no jq binary.
  writeFileSync(join(dir, 'jq'), `#!/usr/bin/env python3
import json
import sys

args = sys.argv[1:]
named = {}
program = None
path = None
index = 0
while index < len(args):
    if args[index] == '--arg':
        named[args[index + 1]] = args[index + 2]
        index += 3
        continue
    if program is None:
        program = args[index]
    elif path is None:
        path = args[index]
    else:
        sys.stderr.write('jq stand-in: unexpected argument\\n')
        sys.exit(2)
    index += 1

with (open(path) if path else sys.stdin) as handle:
    data = json.load(handle)

shape = ' '.join(program.split())

FILTER = '.workflow_runs |= map(select($e == "" or .event == $e))'

# The gh stand-in asks for the fixture's event filter and the step's own program in one
# call: this stand-in applies the filter, then the program that follows it.
if shape.startswith(FILTER):
    event = named.get('e', '')
    data = dict(data, workflow_runs=[run for run in data.get('workflow_runs') or []
                                     if event == '' or run.get('event') == event])
    shape = shape[len(FILTER):].lstrip()
    if shape.startswith('|'):
        shape = shape[1:].strip()

if shape == '':
    pass
elif shape == '[.workflow_runs[] | select(.head_branch == "main") | {status, conclusion}]':
    data = [{'status': run.get('status'), 'conclusion': run.get('conclusion')}
            for run in data.get('workflow_runs') or [] if run.get('head_branch') == 'main']
elif shape == '[.workflow_runs[] | select(.head_branch == "2.x" and (.event == "push" or .event == "workflow_dispatch")) | {status, conclusion}]':
    data = [{'status': run.get('status'), 'conclusion': run.get('conclusion')}
            for run in data.get('workflow_runs') or []
            if run.get('head_branch') == '2.x' and run.get('event') in ('push', 'workflow_dispatch')]
elif shape == '[.[] | select(.conclusion == "success")] | length':
    data = len([run for run in data if run.get('conclusion') == 'success'])
elif shape == '[.[] | select(.status != "completed")] | length':
    data = len([run for run in data if run.get('status') != 'completed'])
else:
    sys.stderr.write('jq stand-in: unsupported program ' + program + '\\n')
    sys.exit(3)

print(json.dumps(data, indent=2))
`)
  chmodSync(join(dir, 'jq'), 0o755)
  // gh stand-in: shell builtins only, so each question the gate asks costs one jq start.
  writeFileSync(join(dir, 'gh'), `#!/bin/bash
[ "$1" = api ] && [ "$3" = --jq ] || exit 2
echo "$2" >> "$CALLS"
n=0
while IFS= read -r _; do n=$((n + 1)); done < "$CALLS"
fixture="$FIXTURES/$n.json"
[ -f "$fixture" ] || fixture="$FIXTURES/last.json"
case "$2" in
  *event=*) event=\${2##*event=}; event=\${event%%&*} ;;
  *) event="" ;;
esac
jq --arg e "$event" '.workflow_runs |= map(select($e == "" or .event == $e)) | '"$4" "$fixture"
`)
  chmodSync(join(dir, 'gh'), 0o755)
  fixtures.forEach((runs, i) => writeFileSync(join(dir, i === fixtures.length - 1 ? 'last.json' : `${i + 1}.json`), JSON.stringify({ workflow_runs: runs })))
  const calls = join(dir, 'calls')
  writeFileSync(calls, '')
  const result = spawnSync('bash', ['-c', `unset SECONDS; SECONDS=0\nsleep() { SECONDS=$((SECONDS + $1)); }\n${gateScript()}`], { encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURES: dir, CALLS: calls, GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: sha } })
  const why = `${result.stdout}${result.stderr}${result.error ? ` ${result.error.message}` : ''}${result.signal ? ` signal ${result.signal}` : ''}`
  return { ...result, why, sha, calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean) }
}

test('a 2.x release needs a passed shaders-2x.yml run on 2.x for its commit, from a push or a dispatch, before any build job', t => {
  const text = workflow('release')
  const step = gateStep()
  assert.ok(gateScript(), 'verify-source must require a passed shaders-2x.yml run on 2.x')
  assert.doesNotMatch(step, /^ {6}(if|continue-on-error):/m, 'the gate runs, and fails the job, on every release')
  assert.doesNotMatch(jobBlock(text, 'verify-source'), /^ {4}(if|continue-on-error):/m, 'verify-source runs, and fails the release, every time')
  assert.match(jobBlock(text, 'verify-source'), /\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/, 'the gate can read workflow runs')
  for (const job of ['build-js-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows', 'build-shader-bundle']) {
    assert.match(jobBlock(text, job), /needs:.*verify-source/, `release/${job} must wait for the gate`)
  }
  const run = (head_branch, event, status, conclusion) => ({ head_branch, event, status, conclusion })
  for (const event of ['push', 'workflow_dispatch']) {
    const passed = runGate(t, [[run('2.x', event, 'completed', 'success')]])
    assert.equal(passed.status, 0, `a passed ${event} run releases: ${passed.why}`)
    assert.deepEqual(passed.calls, [`repos/owner/repository/actions/workflows/shaders-2x.yml/runs?head_sha=${passed.sha}&per_page=50`])
  }
  for (const [name, runs] of [['no run', []], ['a failed run', [run('2.x', 'push', 'completed', 'failure')]],
    ['a passed run on another branch', [run('main', 'push', 'completed', 'success')]],
    ['a passed run of another event', [run('2.x', 'pull_request', 'completed', 'success')]]]) {
    const refused = runGate(t, [runs])
    assert.equal(refused.status, 1, `${name} is refused: ${refused.why}`)
    assert.match(refused.stdout, /No passed shaders-2x\.yml run on 2\.x/, name)
  }
  const waited = runGate(t, [[run('2.x', 'workflow_dispatch', 'in_progress', null)], [run('2.x', 'workflow_dispatch', 'completed', 'success')]])
  assert.equal(waited.status, 0, `a run still finishing is waited for: ${waited.why}`)
  assert.equal(waited.calls.length, 2)
  const late = runGate(t, [[run('2.x', 'push', 'in_progress', null)]])
  assert.equal(late.status, 1, `a run that does not finish within the wait is refused: ${late.why}`)
  assert.match(late.stdout, /did not finish within the wait/)
  assert.equal(late.calls.length, 41, 'the gate asks every 15 seconds and gives up after 600')
})

// The downstream notice goes out only for a 1.x tree: a 2.x tree pushed to main by mistake queues no port work.
const notifySteps = () => [...jobBlock(workflow('downstream'), 'notify').matchAll(/\n {6}- name: ([^\n]+)\n([\s\S]*?)(?=\n {6}- name:|\n {6}#|$)/g)]
  .map(([, name, body]) => ({ name, body }))
const guardStep = () => notifySteps().find(step => step.name === 'Require a 1.x tree')
const guardScript = () => {
  const lines = guardStep().body.split('\n'), start = lines.findIndex(line => /^ {8}run: \|$/.test(line))
  return lines.slice(start + 1).filter(line => line.startsWith('          ') || line === '').map(line => line.slice(10)).join('\n')
}

// The guard reads the version with python3 and tomllib, which Python 3.11 added. CI's python3 has it; a developer's
// python3 can be older (macOS ships 3.9). The guard runs here with the first interpreter on PATH that has tomllib,
// under the name python3, so the script under test is the workflow's own.
const PYTHONS = ['python3', ...Array.from({ length: 10 }, (_, i) => `python3.${20 - i}`)]
const pythonWithTomllib = (env = process.env) => {
  for (const name of PYTHONS) {
    const found = spawnSync('bash', ['-c', `command -v ${name}`], { encoding: 'utf8', env, timeout: 10000 }).stdout?.trim() ?? ''
    if (found.startsWith('/') && spawnSync(found, ['-c', 'import tomllib'], { env, timeout: 10000 }).status === 0) return found
  }
  return null
}

test('the guard\'s interpreter is the first on PATH that imports tomllib', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream-python-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Each name the search tries is a stand-in here, so the host's own interpreters are never reached. A stand-in answers
  // only the probe, `-c import tomllib`, with its status, and any other call with 3.
  const shim = (name, status) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n[ "$1" = "-c" ] && [ "$2" = "import tomllib" ] && exit ${status}\nexit 3\n`)
    chmodSync(join(dir, name), 0o755)
  }
  const env = { PATH: `${dir}:/bin` }
  for (const name of PYTHONS) shim(name, 1)
  assert.equal(pythonWithTomllib(env), null, 'none has tomllib')
  shim('python3.12', 127)
  shim('python3.11', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3.11'), 'a broken interpreter is passed over')
  shim('python3.12', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3.12'), 'the newest that has it, after python3')
  shim('python3', 0)
  assert.equal(pythonWithTomllib(env), join(dir, 'python3'), 'python3 first, when it has it')
})

test('the downstream guard reads the pushed version and refuses any major other than 1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const python = pythonWithTomllib()
  assert.ok(python, `the guard needs Python 3.11 or later, which has tomllib; none of ${PYTHONS.join(', ')} on PATH has it`)
  writeFileSync(join(dir, 'python3'), `#!/bin/sh\nexec '${python.replaceAll("'", "'\\''")}' "$@"\n`)
  chmodSync(join(dir, 'python3'), 0o755)
  // A stand-in for curl: it serves the fixture only for pyproject.toml at the pushed commit, and fails as an unreachable file does.
  const sha = 'a'.repeat(40)
  writeFileSync(join(dir, 'curl'), `#!/bin/sh\nfor last; do :; done\n[ "$last" = "https://raw.githubusercontent.com/owner/repository/${sha}/pyproject.toml" ] || exit 22\n[ -f "$FIXTURE" ] || exit 22\ncat "$FIXTURE"\n`)
  chmodSync(join(dir, 'curl'), 0o755)
  const run = metadata => {
    const fixture = join(dir, 'pyproject.toml')
    rmSync(fixture, { force: true })
    if (metadata !== null) writeFileSync(fixture, metadata)
    return spawnSync('bash', ['-c', guardScript()], { encoding: 'utf8',
      env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, FIXTURE: fixture, GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: sha } })
  }
  const project = version => `[project]\nname = "noisemaker"\nversion = "${version}"\n\n[tool.mypy]\npython_version = "3.11"\n`
  for (const version of ['1.0', '1.5']) assert.equal(run(project(version)).status, 0, `${version} notifies`)
  const refused = run(project('2.0'))
  assert.notEqual(refused.status, 0)
  assert.match(refused.stdout, /declares version 2\.0, of major 2/)
  for (const [name, metadata] of [['a missing version', '[project]\nname = "noisemaker"\n'], ['an unreadable version', project('two')],
    ['a file that is not TOML', 'version = "1.0\n'], ['an unreadable file', null]]) {
    const result = run(metadata)
    assert.notEqual(result.status, 0, `${name} is refused`)
    assert.match(result.stdout, /no downstream notice is sent/, name)
  }
})

test('the downstream guard runs before the token and the notice, every time', () => {
  const names = notifySteps().map(step => step.name)
  const guard = names.indexOf('Require a 1.x tree')
  assert.ok(guard >= 0, 'the guard step exists')
  assert.ok(guard < names.indexOf('Mint GitHub App token'), 'the guard is before the token step')
  assert.ok(guard < names.indexOf('Notify'), 'the guard is before the notice')
  assert.doesNotMatch(guardStep().body, /^ {8}(if|continue-on-error):/m, 'the guard has no condition and cannot be skipped')
})

// The branch-isolation contract of AGENTS.md: a clone works only on the branch it holds, main merges
// into 2.x and never the reverse, and no other branch, worktree or pull request exists. CLAUDE.md
// and GEMINI.md import the file, so every agent surface reads the same rules. The section checks are
// pure helpers over text, so a mutation fixture here never touches the files on disk.
const repoFile = name => new URL(`../${name}`, import.meta.url)
const isRegularFile = name => lstatSync(repoFile(name)).isFile()
const branchesSection = text => text.match(/^## Branches\n+([\s\S]*?)(?=\n## |(?![\s\S]))/m)?.[1] ?? ''

const assertBranchesContract = section => {
  assert.match(section, /\bmain\b/, 'main is named')
  assert.match(section, /Noisemaker 1\.x/, 'main is named as Noisemaker 1.x')
  assert.match(section, /\b2\.x\b/, '2.x is named')
  assert.match(section, /Noisemaker 2/, '2.x is named as Noisemaker 2')
  assert.match(section, /own clone/, 'each branch is worked on in its own clone')
  assert.match(section, /`main`[^`]*`2\.x`[^.]*merged|merged into `2\.x`/, 'main is the only source of merges into 2.x')
  assert.match(section, /[Nn]ever merge or push `2\.x` into `main`/, 'merging or pushing 2.x into main is forbidden')
  assert.match(section, /[Nn]ever create another branch[^.]*worktree[^.]*pull request/, 'another branch, worktree or pull request is forbidden')
}

test('AGENTS.md is a regular file whose ## Branches section pins the branch-isolation rules', () => {
  assert.ok(isRegularFile('AGENTS.md'), 'AGENTS.md must be a regular file, not a symlink')
  assertBranchesContract(branchesSection(readFileSync(repoFile('AGENTS.md'), 'utf8')))
})

for (const name of ['CLAUDE.md', 'GEMINI.md']) {
  test(`${name} is a regular file that imports @AGENTS.md`, () => {
    assert.ok(isRegularFile(name), `${name} must be a regular file, not a symlink`)
    assert.equal(readFileSync(repoFile(name), 'utf8'), '@AGENTS.md\n', `${name} must hold exactly the @AGENTS.md import`)
  })
}

test('the branch-isolation assertions fail on a renamed, dropped or weakened section, from text alone', () => {
  const text = readFileSync(repoFile('AGENTS.md'), 'utf8')
  for (const [name, mutated] of [
    ['a renamed section heading', text.replace('## Branches', '## Branch rules')],
    ['a reversed merge direction', text.replace(/`main` is merged into `2\.x`\./, '`2.x` is merged into `main`.')],
    ['a removed worktree and pull request ban', text.replace(/, a worktree or a pull request/, '')],
    ['a dropped section', text.replace(/\n## Branches\n[\s\S]*$/, '\n')],
  ]) assert.throws(() => assertBranchesContract(branchesSection(mutated)), name)
})
