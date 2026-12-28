import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
// The secrets the workflows read at the 2.x branch point, plus the app settings merged from main.
const SECRETS = ['AUTOMATION_APP_CLIENT_ID', 'AUTOMATION_APP_PRIVATE_KEY',
  'EXPORT_KIT_RELEASE_WORKFLOW', 'LIBRARY_RELEASE_WORKFLOW', 'NOISEDECK_APP_CLIENT_ID', 'NOISEDECK_APP_PRIVATE_KEY',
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

test('the 2.x downstream notice sends only the engine push range', () => {
  const text = workflow('downstream-2x')
  assert.deepEqual(pushBlock(text).trim().split('\n').map(line => line.trim()),
    ['branches: [2.x]', 'paths:', "- 'shaders/src/**'", "- '!**.md'"])
  assert.deepEqual(jobNames(text), ['notify'])
  assert.equal(text.match(/event_type=push/g)?.length, 1)
  assert.doesNotMatch(text, /workflow_dispatch|workflow run|release\.json/)
  for (const [field, value] of Object.entries({ repo: 'repository', ref: 'ref', before: 'event.before', after: 'event.after', forced: 'event.forced' })) {
    assert.ok(text.includes('client_payload[' + field + ']=${{ github.' + value + ' }}'))
  }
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
        assert.match(block, /\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x' && inputs\.mode == 'prerelease' && !failure\(\) && !cancelled\(\) &&\n/, 'the prerelease runs only for a manual prerelease dispatch on 2.x')
        assert.doesNotMatch(block, MAIN_ONLY)
      } else if (file === 'export-kits.yml' && job === 'dispatch-2x') {
        assert.match(block, /^ {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x'\n/m, 'the 2.x export-kit dispatch runs only for a manual dispatch on 2.x')
        assert.doesNotMatch(block, MAIN_ONLY)
        assert.doesNotMatch(block, /refs\/heads\/(?!2\.x\b)/, 'the 2.x export-kit dispatch names no branch ref but 2.x')
        assert.match(block, /-f series=2\.0/, 'the 2.x export-kit dispatch targets series 2.0 only')
        assert.match(block, /-f engine_version="\$ENGINE_VERSION"/, 'the 2.x export-kit dispatch passes an explicit 2.x engine version')
        assert.match(block, /actions\/workflows\/shaders-2x\.yml\/runs\?head_sha=/, 'the 2.x export-kit dispatch requires a passed shaders-2x.yml run for the commit')
        assert.match(block, /select\(\.head_branch == "2\.x" and \.event == "workflow_dispatch"\)/, 'the kit gate reads dispatch runs only: a push run is the quick tier')
        assert.match(block, /--arg d "Shaders 2\.x deep @ \$sha" --arg p "Shaders 2\.x prerelease @ \$sha"/, 'the kit gate needs a deep or prerelease run at exactly the kit commit')
        assert.match(block, /select\(\(\.title == \$d or \.title == \$p\) and \.conclusion == "success"\)/)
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
    assert.doesNotMatch(text, /permission-actions\s*:\s*write/, `${file} cannot dispatch a workflow with a minted token`)
    // A workflow's own token may dispatch only the deep tier of shaders-2x.yml,
    // from its two chaining jobs (see the tier test below).
    assert.doesNotMatch(text.slice(0, text.indexOf('\njobs:\n')), /\bactions\s*:\s*write\b/, `${file} grants no workflow-wide actions: write`)
    for (const job of jobNames(text)) {
      if (!/\bactions\s*:\s*write\b/.test(jobBlock(text, job))) continue
      assert.ok(file === 'shaders-2x.yml' && ['chain', 'deep-kick'].includes(job), `${file}/${job} cannot dispatch a workflow with its own token`)
    }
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
  // A prerelease tests the requested SHA, which can differ from the dispatch
  // head. Only deep dispatches share a queue. Keep every waiting run:
  // the default queue: single cancels a waiting run when the next one arrives.
  const header = text.slice(0, text.indexOf('\njobs:\n'))
  const concurrency = header.match(/(?:^|\n)concurrency:\n((?: {2}[^\n]*(?:\n|$))+)/)?.[1] ?? ''
  assert.match(concurrency, /^ {2}group: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.mode == 'prerelease' && format\('shaders-2x-dispatch-prerelease-\{0\}', inputs\.sha\) \|\| github\.event_name == 'workflow_dispatch' && 'shaders-2x-dispatch-deep' \|\| format\('shaders-2x-push-\{0\}', github\.sha\) \}\}$/m,
    'shaders-2x.yml keys pushes by commit and prereleases by requested SHA, preserving the deep queue')
  assert.match(concurrency, /^ {2}cancel-in-progress: false$/m,
    'shaders-2x.yml must set cancel-in-progress: false so running runs finish')
  assert.match(concurrency, /^ {2}queue: max$/m, 'no waiting deep or prerelease run is replaced')
  // The only job-level groups are the kick's and the chain's, which serialize their decisions.
  const jobLevel = jobNames(text).filter(job => /^ {4}concurrency:/m.test(jobBlock(text, job)))
  assert.deepEqual(jobLevel.sort(), ['chain', 'deep-kick'], 'only the deep-tier decisions have a job-level group')
  for (const job of jobLevel) {
    assert.match(jobBlock(text, job), /\n {4}concurrency:\n {6}group: shaders-2x-deep-decision\n {6}cancel-in-progress: false\n {6}queue: max\n/,
      `${job} decides in the one serialized decision group, and no waiting decision is replaced`)
  }
  assert.match(header, /\nrun-name: \$\{\{ github\.event_name == 'workflow_dispatch' && format\('Shaders 2\.x \{0\} @ \{1\}', inputs\.mode, inputs\.sha\) \|\| format\('Shaders 2\.x push @ \{0\}', github\.sha\) \}\}\n/,
    'the run name records the mode and the SHA, which the gates and the chain read')
  assert.match(text, /\n {6}mode:\n[\s\S]*?\n {8}type: choice\n {8}default: prerelease\n {8}options:\n {10}- prerelease\n {10}- deep\n/,
    'the dispatch mode is prerelease by default, or deep')
  assert.doesNotMatch(text, /STATIC_SITE_RELEASE_WORKFLOW|EXPORT_KIT_RELEASE_WORKFLOW|QUEUE_REPOSITORY|-f site=|(?<!actions\/workflows\/shaders-2x\.yml)\/dispatches\b/,
    'shaders-2x.yml dispatches no site, docs, export-kit or downstream release')
  const prerelease = jobBlock(text, 'prerelease')
  assert.match(prerelease, /\n {4}needs: named-sha\n/)
  assert.match(prerelease, /needs\.named-sha\.result == 'success'/)
  assert.doesNotMatch(prerelease, /needs\.(test|docs|bundle|gpu-prerelease-w25)\./)
  for (const job of ['gpu-bundles', 'gpu-pragma-p3']) assert.equal(jobBlock(text, job), '', job)
  assert.match(jobBlock(text, 'bundle'), /run: npm run bundle:shaders/)
  assert.match(prerelease, /permissions:\n +contents: read\n +actions: read/)
  assert.match(prerelease, /GH_TOKEN: \$\{\{ github\.token \}\}/)
  assert.match(prerelease, /NAMED: \$\{\{ inputs\.sha \}\}/)
  assert.match(prerelease, /ref: \$\{\{ inputs\.sha \}\}\n +fetch-depth: 0/)
  assert.match(prerelease, /mergedDeliveryReference\(process\.cwd\(\), process\.env\.NAMED, process\.env\.NOISEMAKER_RUN_CREATED_AT\)/)
  assert.doesNotMatch(prerelease, /delivery-reference\.json/)
  assert.doesNotMatch(prerelease, /github\.sha/)
  assert.match(prerelease, /-f "sha=\$NAMED"/, 'the prerelease dispatches the tested commit')
  assert.match(prerelease, /-f line=prerelease/)
})

const gpuMatrix = block => [...block.matchAll(/^ {10}- suite: ([a-z0-9:-]+)\n {12}name: (.+)$/gm)]
  .map(([, suite, name]) => ({ suite, name }))

test('shaders-2x.yml keeps the engine contracts and leaves the effect gates to Hub', () => {
  const main = workflow('shaders'), line = workflow('shaders-2x')
  const moved = new Set([
    'Verify shader parity attestations (CPU only)',
    'Run shader structure tests',
    'Run effect string catalog tests',
    'Verify pixel pins on both GPU backends',
  ])
  for (const job of ['test', 'gpu']) {
    const targets = job === 'gpu' ? ['gpu', 'gpu-linux', 'gpu-linux-suites'] : ['test', 'render']
    const ours = targets.flatMap(name => stepNames(jobBlock(line, name)))
    if (job === 'gpu') ours.push(...gpuMatrix(jobBlock(line, 'gpu-linux-suites')).map(entry => entry.name))
    for (const name of stepNames(jobBlock(main, job))) {
      assert.equal(ours.includes(name), !moved.has(name), `shaders-2x/${job}: ${name}`)
    }
    for (const target of targets) {
      assert.doesNotMatch(jobBlock(line, target).replace(/^[\s\S]*?\n {4}steps:\n/, ''), /^ {6}if:/m, `no step of shaders-2x/${target} is conditional`)
    }
  }
  assert.match(jobBlock(line, 'gpu'), /\n {6}group: noisemaker-gpu\n/)
  const prereleaseW25 = jobBlock(line, 'gpu-prerelease-w25')
  assert.match(prereleaseW25, /\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x' && inputs\.mode == 'prerelease'\n/)
  assert.match(prereleaseW25, /\n {4}timeout-minutes: 30\n/)
  assert.match(prereleaseW25, /^ {6}run: node --test shaders\/tests\/test_gaussian_capacity\.mjs$/m)
  assert.doesNotMatch(prereleaseW25, /test_w25_(?:classic|loop)/)
  assert.doesNotMatch(prereleaseW25, /npm run test:shaders:prerelease-w25/)
  assert.doesNotMatch(prereleaseW25.replace(/^[\s\S]*?\n {4}steps:\n/, ''), /^ {6}(if|continue-on-error):/m)
})

test('Linux runs the shared GPU contracts while device-specific pins stay on the existing runner', () => {
  const line = workflow('shaders-2x'), linux = jobBlock(line, 'gpu-linux'), apple = jobBlock(line, 'gpu')
  const matrix = jobBlock(line, 'gpu-linux-suites')
  assert.match(linux, /^ {4}name: Linux GPU tests$/m)
  assert.doesNotMatch(linux, /^ {4}strategy:/m)
  for (const job of [linux, matrix]) {
    assert.match(job, /\n {4}if: github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x' && needs\.named-sha\.outputs\.deep_passed != 'true'\n/)
  }
  for (const job of [linux, matrix, jobBlock(line, 'gpu-prerelease-w25')]) {
    assert.match(job, /\n {6}group: noisemaker-linux-gpu\n/)
    assert.match(job, /\n {6}labels: \[noisemaker-linux-gpu\]\n/)
    assert.match(job, /\n {6}NOISEMAKER_TEST_GPU: nvidia\n/)
    assert.match(job, /ref: \$\{\{ inputs\.sha \}\}\n {8}persist-credentials: false/)
    assert.match(job, /^ {6}run: npm ci --ignore-scripts --no-bin-links$/m)
    assert.match(job, /^ {6}run: node node_modules\/playwright\/cli\.js install chromium$/m)
  }
  assert.match(matrix, /\n {4}strategy:\n {6}fail-fast: false\n {6}matrix:\n {8}include:\n/)
  assert.doesNotMatch(matrix, /\n +(?:exclude|max-parallel):/)
  assert.match(matrix, /^ {4}- name: \$\{\{ matrix\.name \}\}\n {6}run: npm run test:shaders:\$\{\{ matrix\.suite \}\}$/m)
  assert.match(matrix, /^ {6}NOISEMAKER_SOURCE_SHA: \$\{\{ inputs\.sha \}\}$/m)
  const entries = gpuMatrix(matrix)
  assert.deepEqual(entries.map(entry => entry.suite).sort(), ['frame-export-orientation'])
  const main = jobBlock(workflow('shaders'), 'gpu')
  for (const { suite, name } of entries) {
    assert.ok(main.includes(`    - name: ${name}\n      run: npm run test:shaders:${suite}\n`), `${suite} keeps its main command`)
    assert.doesNotMatch(apple, new RegExp(`^ {6}run: npm run test:shaders:${suite}$`, 'm'), `${suite} runs once per workflow`)
  }
  for (const suite of ['landscape', 'storage-textures']) {
    const command = new RegExp(`^ {6}run: npm run test:shaders:${suite}$`, 'm')
    assert.match(linux, command, `${suite} runs unchanged on Linux`)
    assert.doesNotMatch(apple, command, `${suite} runs once per workflow`)
  }
  const scripts = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).scripts
  for (const key of ['pragma:gpu', 'pragma:gpu:push', 'pins', 'structure', 'i18n', 'parity-attestations']) {
    assert.equal(Object.hasOwn(scripts, 'test:shaders:' + key), false, key)
  }
  assert.match(linux, /\n {4}timeout-minutes: 40\n/)
  assert.doesNotMatch(linux, /test_simulation_reproducibility_render/)
  assert.doesNotMatch(scripts['test:shaders:render:webgl2'], /test_simulation_reproducibility_render\.mjs/, 'software WebGL2 omits simulation reproducibility')
  for (const suite of ['render:webgpu', 'visual', 'portable:gpu', 'alpha', 'orientation', 'classic-effects', 'particles']) {
    const command = new RegExp(`^ {6}run: npm run test:shaders:${suite}$`, 'm')
    assert.match(apple, command, `${suite} keeps its current hardware`)
    assert.doesNotMatch(linux, command)
  }
  assert.match(jobBlock(line, 'bundle'), /\n {4}needs: \[named-sha, test, render, gpu, gpu-linux, gpu-linux-suites\]\n/)
})

// The two tiers of shaders-2x.yml. A push runs the quick tier and starts the
// deep tier; GPU jobs run only in dispatch runs. The kick and the chain are the
// only jobs that dispatch, and their dispatch scripts run here with stand-ins
// for git and gh.
const stepScript = (block, name) => {
  const step = block.match(new RegExp(`\\n {4}- name: ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n([\\s\\S]*?)(?=\\n {4}- |$)`))?.[1] ?? ''
  const lines = step.split('\n'), start = lines.findIndex(line => /^ {6}run: \|$/.test(line))
  return start < 0 ? '' : lines.slice(start + 1).filter(line => line.startsWith('        ') || line === '').map(line => line.slice(8)).join('\n')
}
const stubDir = t => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-tier-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const tool = (name, body) => { writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`); chmodSync(join(dir, name), 0o755) }
  // The prerelease checkout and dispatch head can differ.
  tool('git', [
    'case "$*" in',
    '  "rev-parse HEAD") echo "${STUB_CHECKOUT-$NAMED}" ;;',
    '  "merge-base --is-ancestor $NAMED $GITHUB_SHA") exit "${STUB_ANCESTOR_EXIT:-0}" ;;',
    '  "ls-remote "*" refs/heads/2.x") printf \'%s\\trefs/heads/2.x\\n\' "$STUB_HEAD" ;;',
    '  *) exit 2 ;;',
    'esac'].join('\n'))
  // Compare returns behind_by. A successful push returns its SHA.
  // The dispatch runs endpoint returns "id status title", as the decision's --jq program
  // prints them. A POST to the dispatches endpoint records the dispatch, lists
  // its run as queued and prints its workflow_run_id, unless the fixture's
  // STUB_RUN_ID is "none". A read of /actions/runs/<id> answers as GitHub does
  // when the run is just created: a --jq program that reads display_title gets
  // the bare workflow name "Shaders 2.x" (STUB_TITLE overrides it), and any
  // other program gets "event head_branch path" (STUB_RUN overrides it). It
  // fails the first STUB_CONFIRM_FAILURES reads.
  tool('gh', [
    'echo "$*" >> "$STUB_DIR/calls"',
    '[ "$1" = workflow ] && exit 0',
    '[ "$1" = api ] || exit 2',
    'case "$*" in',
    '  "api repos/$GITHUB_REPOSITORY/compare/$NAMED...2.x --jq .behind_by") echo "${STUB_BRANCH_BEHIND-0}"; exit "${STUB_BRANCH_EXIT:-0}" ;;',
    '  "api repos/$GITHUB_REPOSITORY/compare/main...$NAMED --jq .behind_by") echo "${STUB_MAIN_BEHIND-0}"; exit "${STUB_COMPARE_EXIT:-0}" ;;',
    '  *"/actions/workflows/shaders-2x.yml/runs?event=push&"*) echo "${STUB_SHADERS_PUSH-$NAMED}"; exit "${STUB_PUSH_EXIT:-0}" ;;',
    '  *"/actions/workflows/js.yml/runs?event=push&"*) echo "${STUB_JS_PUSH-$NAMED}" ;;',
    '  *"--method POST"*/actions/workflows/shaders-2x.yml/dispatches*)',
    '    [ "$STUB_DISPATCH" = fail ] && { echo "HTTP 422" >&2; exit 1; }',
    '    ref=; mode=; sha=',
    '    for a; do case "$a" in ref=*) ref=${a#ref=} ;; "inputs[mode]="*) mode=${a#*=} ;; "inputs[sha]="*) sha=${a#*=} ;; esac; done',
    '    id=$((900 + $(wc -l < "$STUB_DIR/active")))',
    '    echo "dispatch ref=$ref mode=$mode sha=$sha" >> "$STUB_DIR/calls"',
    '    echo "$id queued Shaders 2.x $mode @ $sha" >> "$STUB_DIR/active"',
    '    [ "$STUB_RUN_ID" = none ] || echo "$id"',
    '    exit 0 ;;',
    '  *"/actions/runs/"[0-9]*)',
    '    reads=$(grep -c "/actions/runs/[0-9]" "$STUB_DIR/calls")',
    '    [ "$reads" -le "${STUB_CONFIRM_FAILURES:-0}" ] && { echo "HTTP 404" >&2; exit 1; }',
    '    for a; do case "$a" in */actions/runs/*) id=${a##*/} ;; esac; done',
    '    case "$*" in',
    '      *display_title*) echo "workflow_dispatch ${STUB_TITLE:-Shaders 2.x}" ;;',
    '      *) echo "${STUB_RUN:-workflow_dispatch 2.x .github/workflows/shaders-2x.yml}" ;;',
    '    esac',
    '    exit 0 ;;',
    '  *) cat "$STUB_DIR/active"; exit 0 ;;',
    'esac'].join('\n'))
  tool('sleep', 'echo "sleep $*" >> "$STUB_DIR/calls"')
  writeFileSync(join(dir, 'active'), '')
  writeFileSync(join(dir, 'calls'), '')
  return dir
}
const runDispatchScript = (t, script, { head, active = [], env = {}, dir = null }) => {
  dir ??= stubDir(t)
  if (active.length) writeFileSync(join(dir, 'active'), active.map(([id, title, status = 'queued']) => `${id} ${status} ${title}\n`).join(''), { flag: 'a' })
  const before = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).length
  const result = spawnSync('bash', ['-c', script], { encoding: 'utf8', timeout: 20000,
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, STUB_DIR: dir, STUB_HEAD: head,
      GITHUB_REPOSITORY: 'owner/repository', GITHUB_RUN_ID: '500', GITHUB_SHA: 'f'.repeat(40), GH_TOKEN: 'token', ...env } })
  const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n').filter(Boolean).slice(before)
  return { ...result, why: `${result.stdout}${result.stderr}`, calls, dispatches: calls.filter(call => call.startsWith('dispatch ')) }
}

test('the CPU and prerelease gates use the same workflow creation time', t => {
  const line = workflow('shaders-2x')
  const cpu = jobBlock(line, 'test')
  const getTime = stepScript(cpu, 'Read the workflow run creation time')
  assert.match(getTime, /actions\/runs\/\$\{GITHUB_RUN_ID\}.*\.created_at \| fromdateiso8601/)
  assert.match(cpu, /created_at: \$\{\{ steps\.run_time\.outputs\.created_at \}\}/)
  assert.match(cpu, /NOISEMAKER_RUN_CREATED_AT: \$\{\{ steps\.run_time\.outputs\.created_at \}\}\n +run: npm run test:shaders:portable\n/)
  const release = jobBlock(line, 'prerelease')
  assert.match(release, /actions\/runs\/\$\{GITHUB_RUN_ID\}.*\.created_at \| fromdateiso8601/)
  const file = '../shaders/tests/test_portable_delivery_reference.mjs'
  assert.match(readFileSync(new URL(file, import.meta.url), 'utf8'), /mergedDeliveryReference\(root, [^,]+, process\.env\.NOISEMAKER_RUN_CREATED_AT\)/)
  const dir = stubDir(t), output = join(dir, 'output')
  const read = value => runDispatchScript(t, getTime, { dir, head: 'a'.repeat(40), env: { GITHUB_OUTPUT: output, STUB_RUN: value } })
  assert.equal(read('1700000000').status, 0)
  assert.equal(readFileSync(output, 'utf8').trim(), 'created_at=1700000000')
  assert.notEqual(read('null').status, 0)
})

test('dispatch selects prior tags by version at run creation and reports unverifiable history', t => {
  const release = jobBlock(workflow('shaders-2x'), 'prerelease')
  const gate = stepScript(release, 'Select the previous 2.x delivery')
  assert.ok(gate)
  const dir = stubDir(t)
  writeFileSync(join(dir, 'git'), [
    '#!/bin/sh',
    'case "$*" in',
    '  "rev-parse --verify $NAMED^{commit}") echo "$NAMED" ;;',
    '  "rev-parse --verify refs/tags/v2.2.0^{commit}") echo "$NAMED" ;;',
    '  "-c versionsort.suffix=-pre. for-each-ref refs/tags/v2.* --merged $NAMED --sort=-v:refname --format=%(refname:strip=2) %(objecttype) %(taggerdate:unix) %(*objectname)")',
    '    echo "v2.2.0 commit  "',
    '    echo "v2.1.0 tag 90 $NAMED"',
    '    echo "v2.0.1-pre.01 tag 90 $SOURCE"',
    '    echo "v2.0.0 $TYPE 101 $SOURCE"',
    '    echo "v2.0.0-pre.10 tag 100 $SOURCE" ;;',
    '  *) exit 2 ;;',
    'esac'].join('\n'))
  const source = 'c'.repeat(40)
  const run = (cutoff, type = 'tag') => runDispatchScript(t, gate, { dir, head: 'a'.repeat(40),
    env: { NAMED: 'b'.repeat(40), STUB_RUN: cutoff, TYPE: type, SOURCE: source } })
  for (const [time, version] of [['100', '2.0.0-pre.10'], ['101', '2.0.0']]) {
    const current = run(time)
    assert.equal(current.status, 0, current.why)
    assert.doesNotMatch(current.stdout, /::warning::/)
    assert.ok(current.stdout.includes('Delivery reference ' + version + ' ' + source), current.why)
  }
  for (const report of [run('101', 'commit'), run('101', 'tag invalid'), run('99'), run('')]) {
    assert.equal(report.status, 0, report.why)
    assert.match(report.stdout, /::warning::/)
  }
})

test('a prerelease accepts the tested commit behind the dispatch head and sends only that SHA', t => {
  const job = jobBlock(workflow('shaders-2x'), 'prerelease')
  const script = stepScript(job, stepNames(job)[0])
  const sha = 'a'.repeat(40), newer = 'b'.repeat(40)
  const branch = `api repos/owner/repository/compare/${sha}...2.x --jq .behind_by`
  const main = `api repos/owner/repository/compare/main...${sha} --jq .behind_by`
  for (const head of [newer, sha]) {
    const env = { NAMED: sha, GITHUB_SHA: head }
    const allowed = runDispatchScript(t, script, { head, env })
    assert.equal(allowed.status, 0, allowed.why)
    assert.deepEqual(allowed.calls.slice(0, 2), [branch, main])
    assert.equal(allowed.calls.length, 4)
    for (const [i, file] of ['shaders-2x.yml', 'js.yml'].entries()) {
      assert.equal(allowed.calls[i + 2], `api repos/owner/repository/actions/workflows/${file}/runs?event=push&branch=2.x&head_sha=${sha}&per_page=1 --jq ` +
        '.workflow_runs[0] | select(.status == "completed" and .conclusion == "success") | .head_sha')
    }
    const release = stepScript(job, 'Dispatch the prerelease of noisemaker')
    const sent = runDispatchScript(t, release, { head, env: { ...env, RELEASE_REPOSITORY: 'releases',
      LIBRARY_RELEASE_WORKFLOW: 'library.yml', GITHUB_REPOSITORY_OWNER: 'owner' } })
    assert.equal(sent.status, 0, sent.why)
    assert.deepEqual(sent.calls, [`workflow run library.yml --repo owner/releases --ref main -f library=noisemaker -f sha=${sha} -f line=prerelease`])
  }
})

test('a prerelease enforces ancestry and reports unproven push runs', t => {
  const job = jobBlock(workflow('shaders-2x'), 'prerelease')
  const script = stepScript(job, stepNames(job)[0])
  const sha = 'a'.repeat(40), head = 'b'.repeat(40)
  const run = env => runDispatchScript(t, script, { head, env: { NAMED: sha, GITHUB_SHA: head, ...env } })
  for (const [env, error, calls] of [
    [{ NAMED: 'main' }, /full commit SHA/, 0],
    [{ STUB_CHECKOUT: head }, /checked out/, 0],
    [{ STUB_ANCESTOR_EXIT: '1' }, /dispatch head/, 0],
    [{ STUB_BRANCH_BEHIND: '1' }, /on 2\.x/, 1],
    [{ STUB_BRANCH_EXIT: '1' }, /on 2\.x/, 1],
    [{ STUB_MAIN_BEHIND: '1' }, /contains main/, 2],
    [{ STUB_MAIN_BEHIND: '' }, /contains main/, 2],
    [{ STUB_COMPARE_EXIT: '1' }, /contains main/, 2]
  ]) {
    const denied = run(env)
    assert.equal(denied.status, 1, denied.why)
    assert.match(denied.stdout, /::error::/)
    assert.match(denied.stdout, error)
    assert.equal(denied.calls.length, calls)
  }
  for (const [env, error] of [
    [{ STUB_SHADERS_PUSH: '' }, /shaders-2x\.yml/],
    [{ STUB_JS_PUSH: head }, /js\.yml/],
    [{ STUB_PUSH_EXIT: '1' }, /shaders-2x\.yml/]
  ]) {
    const report = run(env)
    assert.equal(report.status, 0, report.why)
    assert.match(report.stdout, /::warning::/)
    assert.match(report.stdout, error)
    assert.equal(report.calls.length, 4)
  }
})

test('shaders-2x.yml runs a quick tier on every push and the GPU tier only in dispatch runs, and cancels no run', () => {
  const line = workflow('shaders-2x')
  const condition = job => jobBlock(line, job).match(/^ {4}if: ([^\n]*)/m)?.[1] ?? ''
  const pushJobs = jobNames(line).filter(job => !/github\.event_name == 'workflow_dispatch'/.test(condition(job)))
  assert.deepEqual(pushJobs.sort(), ['deep-kick', 'docs', 'test'], 'a push runs the quick tier and the kick, and no GPU job')
  for (const job of jobNames(line)) {
    if (/\n {6}group: noisemaker-/.test(jobBlock(line, job))) {
      assert.match(condition(job), /github\.event_name == 'workflow_dispatch'/, `${job} runs on a GPU runner, so only in dispatch runs`)
      const needs = jobBlock(line, job).match(/^ {4}needs: (.*)$/m)?.[1] ?? ''
      assert.match(needs, /^(?:named-sha|\[named-sha(?:, [a-z0-9-]+)*\])$/, `${job} runs the named commit on a GPU runner only after the named-sha check`)
    }
  }
  for (const job of ['test', 'docs']) assert.match(jobBlock(line, job), /\n {4}runs-on: ubuntu-latest\n/, `${job} runs on a hosted runner`)
  for (const file of workflowFiles()) {
    assert.doesNotMatch(workflowFile(file), /cancel-in-progress:\s*true/, `${file} never cancels a run`)
  }
  assert.doesNotMatch(line, /\bschedule:/, 'the deep tier runs from pushes and its chain, never on a schedule')
  // Only the kick and the chain dispatch, and only the deep tier of this workflow.
  const dispatchers = []
  for (const file of workflowFiles()) {
    for (const job of jobNames(workflowFile(file))) {
      const block = jobBlock(workflowFile(file), job)
      if (/gh workflow run shaders-2x\.yml|actions\/workflows\/shaders-2x\.yml\/dispatches/.test(block)) dispatchers.push(`${file}/${job}`)
    }
  }
  assert.deepEqual(dispatchers.sort(), ['shaders-2x.yml/chain', 'shaders-2x.yml/deep-kick'])
  for (const job of ['chain', 'deep-kick']) {
    const block = jobBlock(line, job)
    assert.doesNotMatch(block, /gh workflow run/, `${job} dispatches through the API, which returns the run id`)
    const confirm = block.match(/[^\n]*\/actions\/runs\/\$\{dispatched\}[^\n]*/g)
    assert.deepEqual(confirm.map(line => line.trim()), ['if run=$(gh api "repos/${GITHUB_REPOSITORY}/actions/runs/${dispatched}" --jq \'"\\(.event) \\(.head_branch) \\(.path | split("@")[0])"\'); then'],
      `${job} confirms the event, branch and workflow that are set when the run is created, never its display title`)
    const calls = block.match(/[^\n]*\/dispatches[^\n]*/g)
    assert.deepEqual(calls.map(call => call.trim()), ['if ! dispatched=$(gh api --method POST -H "X-GitHub-Api-Version: 2026-03-10" "repos/${GITHUB_REPOSITORY}/actions/workflows/shaders-2x.yml/dispatches" -f ref=2.x -f "inputs[mode]=deep" -f "inputs[sha]=${head}" --jq \'.workflow_run_id // empty\'); then'],
      `${job} dispatches only a deep run of the head`)
    assert.match(block, /\n {4}permissions:\n(?: {6}contents: read\n)? {6}actions: write\n/, `${job} holds actions: write and nothing broader`)
  }
  const kick = jobBlock(line, 'deep-kick')
  assert.match(kick, /\n {4}needs: \[test, docs\]\n/, 'the kick waits for the whole quick tier to pass')
  assert.match(kick, /\n {4}if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/2\.x'\n/)
  const chain = jobBlock(line, 'chain')
  assert.match(chain, /\n {4}needs: \[named-sha, test, render, gpu, gpu-linux, gpu-linux-suites, bundle, docs\]\n/, 'the chain follows every deep job')
  assert.match(chain, /\n {4}if: always\(\) && github\.event_name == 'workflow_dispatch' && github\.ref == 'refs\/heads\/2\.x' && inputs\.mode == 'deep'\n/)
  const summary = stepScript(chain, 'Record the commits this deep run covers')
  assert.match(summary, /GITHUB_STEP_SUMMARY/, 'the chain writes the range the run covers')
  assert.match(summary, /Suspect range/, 'a failed run labels its range as suspect')
  assert.match(summary, /git log --oneline "\$\{last\}\.\.\$\{SHA\}"/)
  for (const job of jobNames(line).filter(job => !['deep-kick', 'chain', 'prerelease'].includes(job))) {
    for (const checkout of jobBlock(line, job).matchAll(/- uses: actions\/checkout@[^\n]*\n {6}with:\n {8}ref: ([^\n]*)/g)) {
      assert.match(checkout[1], /^\$\{\{ inputs\.sha( \|\| github\.sha)? \}\}$/, `${job} checks out the dispatch's named SHA`)
    }
  }
})

test('the chain dispatches the next deep run only when 2.x has moved and no other deep run is active', t => {
  const script = stepScript(jobBlock(workflow('shaders-2x'), 'chain'), 'Dispatch the next deep run if 2.x has moved')
  assert.ok(script, 'the chain has its dispatch step')
  const sha = 'a'.repeat(40), head = 'b'.repeat(40)
  const stopped = runDispatchScript(t, script, { head: sha, env: { SHA: sha } })
  assert.equal(stopped.status, 0, stopped.why)
  assert.deepEqual(stopped.dispatches, [], 'an unchanged head stops the chain')
  assert.match(stopped.stdout, /the chain stops/)
  const moved = runDispatchScript(t, script, { head, env: { SHA: sha } })
  assert.equal(moved.status, 0, moved.why)
  assert.deepEqual(moved.dispatches, [`dispatch ref=2.x mode=deep sha=${head}`])
  const self = runDispatchScript(t, script, { head, active: [['500', `Shaders 2.x deep @ ${sha}`]], env: { SHA: sha } })
  assert.equal(self.dispatches.length, 1, 'the chain does not count its own run')
  const busy = runDispatchScript(t, script, { head, active: [['7', `Shaders 2.x deep @ ${head}`]], env: { SHA: sha } })
  assert.equal(busy.status, 0, busy.why)
  assert.deepEqual(busy.dispatches, [], 'another deep run carries the chain')
  const prerelease = runDispatchScript(t, script, { head, active: [['8', `Shaders 2.x prerelease @ ${head}`]], env: { SHA: sha } })
  assert.equal(prerelease.dispatches.length, 1, 'a prerelease run is not a deep run')
})

test('a prerelease reuses render and GPU checks only for a successful deep run at the named SHA', t => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-check-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const output = join(dir, 'output')
  const line = workflow('shaders-2x')
  const named = jobBlock(line, 'named-sha')
  const script = stepScript(named, 'Check for a successful deep run of the named commit')
  assert.match(named, /deep_passed: \$\{\{ steps\.deep\.outputs\.passed \}\}/)
  assert.match(named, /id: deep\n {6}if: inputs\.mode == 'prerelease' && github\.ref == 'refs\/heads\/2\.x'\n/)
  const sha = 'a'.repeat(40)
  const green = {
    event: 'workflow_dispatch', head_branch: '2.x', head_sha: sha,
    display_title: 'Shaders 2.x deep @ ' + sha, status: 'completed', conclusion: 'success',
  }
  function check(runs, expected, exit = 0) {
    writeFileSync(output, '')
    const gh = 'gh() { echo "$RESPONSE"; return "$RC"; }\n'
    const result = spawnSync('bash', ['-c', gh + script], {
      encoding: 'utf8',
      env: { ...process.env, GITHUB_REPOSITORY: 'owner/repo', SHA: sha, GITHUB_OUTPUT: output,
        RESPONSE: JSON.stringify({ workflow_runs: runs }), RC: String(exit) },
    })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(readFileSync(output, 'utf8').trim(), 'passed=' + expected, JSON.stringify(runs))
  }
  check([{ ...green, display_title: 'Shaders 2.x prerelease @ ' + sha }, green], true)
  check([], false)
  check([green], false, 1)
  for (const changed of [
    { event: 'push' }, { head_branch: 'main' }, { head_sha: 'b'.repeat(40) },
    { display_title: 'Shaders 2.x deep @ ' + 'b'.repeat(40) },
    { status: 'in_progress' }, { conclusion: 'failure' }, { conclusion: 'cancelled' },
  ]) check([{ ...green, ...changed }], false)
  check([{ ...green, conclusion: 'failure' }, green], false)

  const bundle = jobBlock(line, 'bundle')
  assert.match(bundle, /!failure\(\) && !cancelled\(\).*needs\.test\.outputs\.ships == 'true'/)
  assert.match(bundle, /needs\.named-sha\.outputs\.deep_passed == 'true' \|\| /)
  for (const job of ['render', 'gpu', 'gpu-linux', 'gpu-linux-suites']) {
    assert.match(jobBlock(line, job), /^ {4}if: .*needs\.named-sha\.outputs\.deep_passed != 'true'$/m)
    assert.ok(bundle.includes("needs." + job + ".result == 'success'"))
  }
  assert.ok(jobBlock(line, 'prerelease').includes("needs.named-sha.result == 'success'"))
})

test('a dispatch runs only a full commit SHA that 2.x contains', t => {
  const block = jobBlock(workflow('shaders-2x'), 'named-sha')
  assert.match(block, /\n {4}if: github\.event_name == 'workflow_dispatch'\n {4}runs-on: ubuntu-latest\n/)
  const script = stepScript(block, 'Require a full commit SHA on 2.x')
  assert.ok(script, 'the named-sha job has its check step')
  const dir = mkdtempSync(join(tmpdir(), 'named-sha-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const remote = join(dir, 'remote'), work = join(dir, 'work'), bin = join(dir, 'bin')
  for (const path of [remote, work, bin]) mkdirSync(path)
  const git = (...args) => spawnSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', ...args],
    { cwd: remote, encoding: 'utf8' }).stdout.trim()
  git('init', '-q', '-b', '2.x')
  git('commit', '-q', '--allow-empty', '-m', 'one')
  const onBranch = git('rev-parse', 'HEAD')
  git('commit', '-q', '--allow-empty', '-m', 'two')
  git('switch', '-q', '-c', 'main')
  git('commit', '-q', '--allow-empty', '-m', 'elsewhere')
  const offBranch = git('rev-parse', 'HEAD')
  git('switch', '-q', '2.x')
  // git: the real git, with the repository URL replaced by the local fixture repository.
  const real = spawnSync('bash', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nfor a; do shift; [ "$a" = "https://github.com/owner/repository.git" ] && a="$STUB_REMOTE"; set -- "$@" "$a"; done\nexec "${real}" "$@"\n`)
  chmodSync(join(bin, 'git'), 0o755)
  const check = (sha, name) => {
    const cwd = mkdtempSync(join(work, `${name}-`))
    const result = spawnSync('bash', ['-c', script], { cwd, encoding: 'utf8', timeout: 20000,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_REMOTE: remote, GITHUB_REPOSITORY: 'owner/repository', SHA: sha } })
    return { ...result, why: `${result.stdout}${result.stderr}` }
  }
  const passed = check(onBranch, 'on-branch')
  assert.equal(passed.status, 0, `a commit on 2.x passes: ${passed.why}`)
  for (const [name, sha] of [['off-branch', offBranch], ['short', onBranch.slice(0, 12)], ['unknown', 'e'.repeat(40)], ['ref', '2.x']]) {
    const refused = check(sha, name)
    assert.equal(refused.status, 1, `${name} is refused: ${refused.why}`)
    assert.match(refused.stdout, /::error::/, name)
  }
})

// The kick and the chain share one serialized decision group, so their
// decisions run one at a time, in arrival order. Each decision that dispatches
// ends only once its run is listed, so the next decision sees it as active.
test('three decisions that queue together dispatch exactly one deep run', t => {
  const line = workflow('shaders-2x')
  const kick = stepScript(jobBlock(line, 'deep-kick'), 'Dispatch a deep run unless one is waiting or running')
  const chain = stepScript(jobBlock(line, 'chain'), 'Dispatch the next deep run if 2.x has moved')
  const head = 'b'.repeat(40), sha = 'a'.repeat(40)
  const shared = stubDir(t)
  const decisions = [['kick', kick, '700'], ['chain', chain, '701'], ['kick', kick, '702']]
  const results = decisions.map(([name, script, id]) => ({ name, ...runDispatchScript(t, script, { head, dir: shared, env: { SHA: sha, GITHUB_RUN_ID: id } }) }))
  for (const result of results) assert.equal(result.status, 0, `${result.name}: ${result.why}`)
  const dispatches = results.flatMap(result => result.dispatches)
  assert.deepEqual(dispatches, [`dispatch ref=2.x mode=deep sha=${head}`])
  assert.match(results[0].stdout, /Dispatched a deep run/)
  for (const result of results.slice(1)) assert.match(result.stdout, /waiting or running/, `${result.name} sees the listed run as active`)
})

test('a deep decision retries confirmation of the same dispatch with bounded delays', t => {
  const line = workflow('shaders-2x'), head = 'c'.repeat(40), sha = 'a'.repeat(40)
  for (const [job, step] of [
    ['deep-kick', 'Dispatch a deep run unless one is waiting or running'],
    ['chain', 'Dispatch the next deep run if 2.x has moved'],
  ]) {
    const script = stepScript(jobBlock(line, job), step)
    for (const failedReads of [0, 4, 5]) {
      const result = runDispatchScript(t, script, { head, env: { SHA: sha, STUB_CONFIRM_FAILURES: String(failedReads) } })
      const label = `${job} with ${failedReads} failed reads`
      assert.equal(result.status, failedReads === 5 ? 1 : 0, `${label}: ${result.why}`)
      assert.deepEqual(result.dispatches, [`dispatch ref=2.x mode=deep sha=${head}`], label)
      assert.equal(result.calls.filter(call => call.includes('/runs?event=')).length, 1, label)
      const trace = result.calls
        .filter(call => call.startsWith('sleep ') || call.includes('/actions/runs/'))
        .map(call => call.includes('/actions/runs/900 ') ? 'read' : call)
      const expected = ['read']
      for (let retry = 0; retry < Math.min(failedReads, 4); retry++) expected.push('sleep 15', 'read')
      assert.deepEqual(trace, expected, label)
      if (failedReads === 5) assert.match(result.stdout, /::error::Deep run 900 for c{40} could not be read\./, label)
    }
  }
})

test('a decision fails loudly when dispatch or run identity is invalid', t => {
  const script = stepScript(jobBlock(workflow('shaders-2x'), 'deep-kick'), 'Dispatch a deep run unless one is waiting or running')
  const head = 'c'.repeat(40)
  // The run is still bare-named ("Shaders 2.x") when the decision reads it.
  const confirmed = runDispatchScript(t, script, { head })
  assert.equal(confirmed.status, 0, `a just-created run with the bare title passes: ${confirmed.why}`)
  assert.match(confirmed.stdout, /Dispatched a deep run for c{40}: run 900\./)
  const refused = runDispatchScript(t, script, { head, env: { STUB_DISPATCH: 'fail' } })
  assert.equal(refused.status, 1, refused.why)
  assert.match(refused.stdout, /::error::The dispatch of a deep run for c{40} failed\./)
  for (const [name, env, error] of [
    ['no run id', { STUB_RUN_ID: 'none' }, /::error::The dispatch of a deep run for c{40} returned no workflow_run_id\./],
    ['a run on another branch', { STUB_RUN: 'workflow_dispatch main .github/workflows/shaders-2x.yml' }, /::error::Run 900 is 'workflow_dispatch main \.github\/workflows\/shaders-2x\.yml', not a 2\.x dispatch of shaders-2x\.yml\./],
    ['a run of another workflow', { STUB_RUN: 'workflow_dispatch 2.x .github/workflows/js.yml' }, /::error::Run 900 is 'workflow_dispatch 2\.x \.github\/workflows\/js\.yml', not a 2\.x dispatch of shaders-2x\.yml\./],
    ['a run of another event', { STUB_RUN: 'push 2.x .github/workflows/shaders-2x.yml' }, /::error::Run 900 is 'push 2\.x \.github\/workflows\/shaders-2x\.yml', not a 2\.x dispatch of shaders-2x\.yml\./],
  ]) {
    const failed = runDispatchScript(t, script, { head, env })
    assert.equal(failed.status, 1, `${name}: ${failed.why}`)
    assert.equal(failed.dispatches.length, 1, name)
    assert.match(failed.stdout, error, name)
  }
})

test('the kick dispatches a deep run for the head of 2.x unless a deep run is waiting or running', t => {
  const script = stepScript(jobBlock(workflow('shaders-2x'), 'deep-kick'), 'Dispatch a deep run unless one is waiting or running')
  assert.ok(script, 'the kick has its dispatch step')
  const head = 'c'.repeat(40)
  const idle = runDispatchScript(t, script, { head })
  assert.equal(idle.status, 0, idle.why)
  assert.deepEqual(idle.dispatches, [`dispatch ref=2.x mode=deep sha=${head}`])
  for (const status of ['requested', 'queued', 'pending', 'waiting', 'in_progress']) {
    const busy = runDispatchScript(t, script, { head, active: [['9', `Shaders 2.x deep @ ${'d'.repeat(40)}`, status]] })
    assert.equal(busy.status, 0, `${status}: ${busy.why}`)
    assert.deepEqual(busy.dispatches, [], `a ${status} deep run is active, and its chain covers the push`)
  }
  const finished = runDispatchScript(t, script, { head, active: [['9', `Shaders 2.x deep @ ${'d'.repeat(40)}`, 'completed']] })
  assert.equal(finished.dispatches.length, 1, 'a completed deep run is not active')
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

// The 2.x release gate: the verify-source step that requires a passed shaders-2x.yml prerelease-mode dispatch run
// on 2.x at exactly the release commit. A push run is the quick tier, and a deep run skips the prerelease gates.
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
elif shape == '[.workflow_runs[] | select(.head_branch == "2.x" and .event == "workflow_dispatch") | {status, conclusion, title: .display_title}]':
    data = [{'status': run.get('status'), 'conclusion': run.get('conclusion'), 'title': run.get('display_title')}
            for run in data.get('workflow_runs') or []
            if run.get('head_branch') == '2.x' and run.get('event') == 'workflow_dispatch']
elif shape == '[.[] | select(.title == $t and .conclusion == "success")] | length':
    data = len([run for run in data if run.get('title') == named['t'] and run.get('conclusion') == 'success'])
elif shape == '[.[] | select(.title == $t and .status != "completed")] | length':
    data = len([run for run in data if run.get('title') == named['t'] and run.get('status') != 'completed'])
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

test('a 2.x release needs a passed shaders-2x.yml prerelease run on 2.x at its commit before any build job', t => {
  const text = workflow('release')
  const step = gateStep()
  assert.ok(gateScript(), 'verify-source must require a passed shaders-2x.yml run on 2.x')
  assert.doesNotMatch(step, /^ {6}(if|continue-on-error):/m, 'the gate runs, and fails the job, on every release')
  assert.doesNotMatch(jobBlock(text, 'verify-source'), /^ {4}(if|continue-on-error):/m, 'verify-source runs, and fails the release, every time')
  assert.match(jobBlock(text, 'verify-source'), /\n {4}permissions:\n {6}contents: read\n {6}actions: read\n/, 'the gate can read workflow runs')
  for (const job of ['build-js-bundles', 'build-standalone-linux', 'build-standalone-macos', 'build-standalone-windows', 'build-shader-bundle']) {
    assert.match(jobBlock(text, job), /needs:.*verify-source/, `release/${job} must wait for the gate`)
  }
  const sha = 'b'.repeat(40)
  const run = (head_branch, event, status, conclusion, display_title = `Shaders 2.x prerelease @ ${sha}`) =>
    ({ head_branch, event, status, conclusion, display_title })
  const passed = runGate(t, [[run('2.x', 'workflow_dispatch', 'completed', 'success')]])
  assert.equal(passed.status, 0, `a passed prerelease run releases: ${passed.why}`)
  assert.deepEqual(passed.calls, [`repos/owner/repository/actions/workflows/shaders-2x.yml/runs?head_sha=${passed.sha}&per_page=50`])
  for (const [name, runs] of [['no run', []], ['a failed prerelease run', [run('2.x', 'workflow_dispatch', 'completed', 'failure')]],
    ['a passed push run, the quick tier', [run('2.x', 'push', 'completed', 'success', `Shaders 2.x push @ ${sha}`)]],
    ['a passed deep run, which skips the prerelease gates', [run('2.x', 'workflow_dispatch', 'completed', 'success', `Shaders 2.x deep @ ${sha}`)]],
    ['a passed prerelease run named for another commit', [run('2.x', 'workflow_dispatch', 'completed', 'success', `Shaders 2.x prerelease @ ${'c'.repeat(40)}`)]],
    ['a passed run on another branch', [run('main', 'workflow_dispatch', 'completed', 'success')]],
    ['a passed run of another event', [run('2.x', 'pull_request', 'completed', 'success')]]]) {
    const refused = runGate(t, [runs])
    assert.equal(refused.status, 1, `${name} is refused: ${refused.why}`)
    assert.match(refused.stdout, /No passed shaders-2x\.yml run on 2\.x/, name)
  }
  const waited = runGate(t, [[run('2.x', 'workflow_dispatch', 'in_progress', null)], [run('2.x', 'workflow_dispatch', 'completed', 'success')]])
  assert.equal(waited.status, 0, `a prerelease run still finishing is waited for: ${waited.why}`)
  assert.equal(waited.calls.length, 2)
  const notWaited = runGate(t, [[run('2.x', 'workflow_dispatch', 'in_progress', null, `Shaders 2.x deep @ ${sha}`)]])
  assert.equal(notWaited.status, 1, `a deep run still finishing is not waited for: ${notWaited.why}`)
  assert.equal(notWaited.calls.length, 1)
  const late = runGate(t, [[run('2.x', 'workflow_dispatch', 'in_progress', null)]])
  assert.equal(late.status, 1, `a run that does not finish within the wait is refused: ${late.why}`)
  assert.match(late.stdout, /did not finish within the wait/)
  assert.equal(late.calls.length, 6, 'the gate asks every 120 seconds and gives up after 600')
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
// Resolve the native shell before a fixture replaces PATH. Git Bash paths and
// shell stand-ins must be executed by that shell on Windows.
const pythonBash = process.platform === 'win32'
  ? spawnSync('bash', ['-c', 'cygpath -w "$(command -v bash)"'], { encoding: 'utf8', timeout: 10000 }).stdout?.trim()
  : 'bash'
const bashPath = path => {
  if (process.platform !== 'win32') return path
  const result = spawnSync(pythonBash, ['-c', 'cygpath -u -- "$1"', 'path', path], { encoding: 'utf8', timeout: 10000 })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
}
const bashEnvironment = (path, extra = {}) => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toUpperCase() !== 'PATH')),
  ...extra,
  PATH: path,
})
const pythonWithTomllib = (env = process.env) => {
  for (const name of PYTHONS) {
    const found = spawnSync(pythonBash, ['-c', `command -v ${name}`], { encoding: 'utf8', env, timeout: 10000 }).stdout?.trim() ?? ''
    if (found.startsWith('/') && spawnSync(pythonBash, ['-c', 'exec "$1" -c "import tomllib"', 'python-probe', found], { env, timeout: 10000 }).status === 0) return found
  }
  return null
}

test('the guard\'s interpreter is the first on PATH that imports tomllib', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream python-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  // Each name the search tries is a stand-in here, so the host's own interpreters are never reached. A stand-in answers
  // only the probe, `-c import tomllib`, with its status, and any other call with 3.
  const shim = (name, status) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n[ "$1" = "-c" ] && [ "$2" = "import tomllib" ] && exit ${status}\nexit 3\n`)
    chmodSync(join(dir, name), 0o755)
  }
  const shellDir = bashPath(dir)
  const env = bashEnvironment(`${shellDir}:/bin`)
  for (const name of PYTHONS) shim(name, 1)
  assert.equal(pythonWithTomllib(env), null, 'none has tomllib')
  shim('python3.12', 127)
  shim('python3.11', 0)
  assert.equal(pythonWithTomllib(env), `${shellDir}/python3.11`, 'a broken interpreter is passed over')
  shim('python3.12', 0)
  assert.equal(pythonWithTomllib(env), `${shellDir}/python3.12`, 'the newest that has it, after python3')
  shim('python3', 0)
  assert.equal(pythonWithTomllib(env), `${shellDir}/python3`, 'python3 first, when it has it')
})

test('the downstream guard reads the pushed version and refuses any major other than 1', t => {
  const dir = mkdtempSync(join(tmpdir(), 'downstream-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const python = pythonWithTomllib()
  const inheritedPath = spawnSync(pythonBash, ['-c', 'printf %s "$PATH"'], { encoding: 'utf8', timeout: 10000 }).stdout?.trim() ?? ''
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
    return spawnSync(pythonBash, ['-c', guardScript()], { encoding: 'utf8',
      env: bashEnvironment(`${bashPath(dir)}:${inheritedPath}`, { FIXTURE: bashPath(fixture), GITHUB_REPOSITORY: 'owner/repository', GITHUB_SHA: sha }) })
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

test('2.x jobs and development commands prepare the pinned Hub catalog before using effects', async () => {
  const { inputs } = await import('../scripts/prepare-hub-effects.mjs')
  const text = workflow('shaders-2x')
  const { scripts } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const ignored = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split('\n')
  for (const name of inputs) assert.ok(ignored.includes('/' + name), name)
  for (const job of [text, workflow('js'), workflow('docs-site')]) assert.ok(pushBlock(job).includes("      - 'hub.json'"))
  assert.equal(scripts['prepare:effects'], 'node scripts/prepare-hub-effects.mjs')
  for (const command of ['dev', 'bundle', 'bundle:shaders', 'bundle:effects', 'test', 'test:non-parity', 'test:shaders', 'lint']) {
    assert.equal(scripts['pre' + command], 'npm run prepare:effects')
  }
  assert.equal(scripts['attest:shader-parity'], 'node scripts/prepare-hub-effects.mjs --attest')
  for (const command of ['manifest', 'strings', 'test:shaders:particles']) {
    assert.equal(scripts['pre' + command], 'npm run prepare:effects')
  }
  assert.match(jobBlock(text, 'test'), /run: npm run prepare:effects/)
  for (const name of ['gpu', 'render', 'gpu-prerelease-w25', 'gpu-linux', 'gpu-linux-suites']) {
    const job = jobBlock(text, name)
    assert.match(job, /SHADE_EFFECTS_DIR: \$\{\{ github\.workspace \}\}\/dist\/effects/, name)
    assert.match(job, /run: npm run bundle:(?:effects|shaders)\b/, name)
    assert.ok(job.indexOf('run: npm run bundle:') < job.indexOf('Install Playwright browsers'), name)
  }
  for (const name of ['gpu', 'render']) {
    assert.match(jobBlock(text, name), /NOISEMAKER_SOURCE_SHA: \$\{\{ inputs\.sha \}\}/)
  }
  for (const name of ['bundle', 'docs', 'render', 'gpu']) assert.match(jobBlock(text, name), /npm run bundle:shaders\b/)
  assert.match(jobBlock(text, 'docs'), /cp -r dist\/effects docs\/_static\//)
  assert.doesNotMatch(jobBlock(text, 'docs'), /cp shaders\/effects\/manifest\.json/)
})

test('Hub pins require a single own commit and attest accepts catalog hyphens', async () => {
  const { pinnedCommit, validateCatalogCommand, isDirectEntry } = await import('../scripts/prepare-hub-effects.mjs')
  const commit = 'a'.repeat(40)
  assert.equal(pinnedCommit({ commit }), commit)
  assert.throws(() => pinnedCommit(Object.assign([], { commit })), /single full Hub commit/)
  assert.throws(() => pinnedCommit(Object.assign(Object.create({ commit }), { other: 1 })), /single full Hub commit/)
  assert.doesNotThrow(() => validateCatalogCommand('--attest', ['filter-3d/foo-bar']))
  for (const ids of [[], ['a/../b'], ['--a/b'], ['a/b\0'], ['a/b', null]]) {
    assert.throws(() => validateCatalogCommand('--attest', ids), /catalog IDs/)
  }
  assert.equal(isDirectEntry('bad\0path'), false)
  assert.equal(isDirectEntry(join(import.meta.dirname, '../scripts/prepare-hub-effects.mjs')), true)
})

test('Hub input verification follows the Git object type for extensionless blobs and dotted trees', async t => {
  const { verifyHubInput } = await import('../scripts/prepare-hub-effects.mjs')
  const { hashGitBlobEntry, computeDirectoryGitTreeId } = await import('../scripts/lib/effects-tree.mjs')
  const stage = mkdtempSync(join(tmpdir(), 'hub-inputs-'))
  t.after(() => rmSync(stage, { recursive: true, force: true }))
  const folder = join(stage, 'data.v2')
  mkdirSync(folder)
  const file = join(folder, 'data')
  writeFileSync(file, 'content')
  const [mode, id] = hashGitBlobEntry(file).split(' ')
  verifyHubInput(stage, 'data.v2/data', `${mode} blob ${id}`)
  verifyHubInput(stage, 'data.v2', '040000 tree ' + computeDirectoryGitTreeId(folder).treeId)
  writeFileSync(file, 'changed')
  assert.throws(() => verifyHubInput(stage, 'data.v2/data', `${mode} blob ${id}`), /mismatched Hub input/)
  assert.throws(() => verifyHubInput(stage, 'data.v2', undefined), /mismatched Hub input/)
})

test('Portable migration strips inert viewport keys on named passes as well as arrays', async () => {
  const { stripInertDimKeys, isDirectEntry } = await import('../scripts/migrate-portable-effects.mjs')
  const pass = { viewport: { width: { value: 2, inherit: true }, height: { inputOverride: true } } }
  for (const passes of [{ draw: pass }, [pass]]) {
    const converted = stripInertDimKeys({ passes })
    assert.deepEqual(Object.values(converted.passes)[0].viewport, { width: { value: 2 }, height: {} })
    assert.equal(pass.viewport.width.inherit, true)
  }
  assert.equal(isDirectEntry('bad\0path'), false)
})

test('Hub inputs reject a floating pin and generate wrappers only from Portable 2.x', async t => {
  const { pinnedCommit, generateCatalog } = await import('../scripts/prepare-hub-effects.mjs')
  for (const commit of [null, 'main', 'latest', 'abcd', '0'.repeat(40)]) {
    assert.throws(() => pinnedCommit({ commit }), /single full Hub commit/)
  }
  const stage = mkdtempSync(join(tmpdir(), 'hub-inputs-'))
  t.after(() => rmSync(stage, { recursive: true, force: true }))
  const catalog = join(stage, 'shaders/tests/fixtures/portable')
  mkdirSync(catalog, { recursive: true })
  const id = 'synth/trial'
  writeFileSync(join(catalog, 'catalog-baseline.json'), JSON.stringify({ effectIds: [id], exportKinds: [[id, 'instance']] }))
  const dir = join(stage, 'shaders/effects', id)
  mkdirSync(join(dir, 'glsl'), { recursive: true })
  writeFileSync(join(dir, 'glsl/trial.glsl'), '#version 300 es\nvoid main() {}\n')
  const file = join(dir, 'definition.json')
  const definition = { format: 'noisemaker-portable-effect', namespace: 'synth', func: 'trial', name: 'Trial',
    passes: { scene: { program: 'trial', inputs: {}, outputs: { fragColor: 'outputTex' } } } }
  writeFileSync(file, JSON.stringify(definition))
  await assert.rejects(generateCatalog(stage), /Expected a catalogued 2.x/)
  writeFileSync(file, JSON.stringify({ ...definition, version: 2 }))
  await generateCatalog(stage)
  assert.match(readFileSync(join(dir, 'definition.js'), 'utf8'), /Generated from definition.json/)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(stage, 'shaders/effects/manifest.json'), 'utf8'))), [id])
  await assert.rejects(generateCatalog(stage), /Unexpected generated Hub input/)
})

test('Hub preparation reuses identical files and refuses to overwrite changed files', async t => {
  const { installInputs } = await import('../scripts/prepare-hub-effects.mjs')
  const temp = mkdtempSync(join(tmpdir(), 'hub-install-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const stage = join(temp, 'stage'), target = join(temp, 'target')
  const names = ['shaders/effects', 'shaders/tests/fixtures/portable/waves.json']
  mkdirSync(join(stage, names[0]), { recursive: true })
  mkdirSync(join(stage, 'shaders/tests/fixtures/portable'), { recursive: true })
  writeFileSync(join(stage, names[0], 'manifest.json'), '{}')
  writeFileSync(join(stage, names[1]), '{}')
  installInputs(stage, target, names)
  const manifest = join(target, names[0], 'manifest.json')
  const ino = lstatSync(manifest).ino
  installInputs(stage, target, names)
  assert.equal(lstatSync(manifest).ino, ino)
  writeFileSync(manifest, 'local')
  assert.throws(() => installInputs(stage, target, names))
  assert.equal(readFileSync(manifest, 'utf8'), 'local')
  rmSync(join(target, names[0]), { recursive: true })
  writeFileSync(join(target, names[1]), 'local')
  assert.throws(() => installInputs(stage, target, names), /Refusing to overwrite/)
  assert.throws(() => lstatSync(manifest), { code: 'ENOENT' })
  assert.equal(readFileSync(join(target, names[1]), 'utf8'), 'local')
})

function hubStage(temp, inputs) {
  return (value, include = value) => {
    const dir = mkdtempSync(join(temp, 'input-'))
    const write = (name, bytes) => {
      mkdirSync(join(dir, name, '..'), { recursive: true })
      writeFileSync(join(dir, name), bytes)
    }
    for (const name of inputs) {
      if (name === 'shaders/effects' || name === 'shaders/shared') continue
      write(name.includes('.') ? name : name + '/item.json', value)
    }
    const id = 'synth/trial'
    write('shaders/tests/fixtures/portable/catalog-baseline.json', JSON.stringify({ effectIds: [id], exportKinds: [[id, 'instance']] }))
    write('shaders/shared/example.glsl', include)
    write('shaders/effects/synth/trial/glsl/trial.glsl', '#version 300 es\nvoid main() {}\n')
    write('shaders/effects/synth/trial/definition.json', JSON.stringify({
      format: 'noisemaker-portable-effect', version: 2, namespace: 'synth', func: 'trial', name: value,
      passes: { scene: { program: 'trial', inputs: {}, outputs: { fragColor: 'outputTex' } } }
    }))
    return dir
  }
}

test('Hub pin refresh replaces only a complete verified predecessor and restores it on failure', async t => {
  const { inputs, installCatalog } = await import('../scripts/prepare-hub-effects.mjs')
  const { computeDirectoryGitTreeId } = await import('../scripts/lib/effects-tree.mjs')
  const temp = mkdtempSync(join(tmpdir(), 'hub-refresh-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const target = join(temp, 'target')
  const state = () => computeDirectoryGitTreeId(target).treeId
  const shared = 'shaders/shared/example.glsl'
  const wrapper = 'shaders/effects/synth/trial/definition.js'
  const fixture = 'shaders/tests/fixtures/w25/waves.json'
  const stage = hubStage(temp, inputs)
  const previous = () => [stage('Old')]
  const unexpected = () => assert.fail('matching inputs must not need the previous pin')
  await installCatalog(stage('Old'), target, unexpected)
  const before = state()
  const ino = lstatSync(join(target, wrapper)).ino
  await installCatalog(stage('Old'), target, unexpected)
  assert.equal(lstatSync(join(target, wrapper)).ino, ino)

  await assert.rejects(installCatalog(stage('New'), target, () => []), /previous Hub pin/)
  assert.equal(state(), before)
  for (const name of [wrapper, shared, fixture]) {
    const file = join(target, name)
    const original = readFileSync(file)
    writeFileSync(file, 'local edit')
    const dirty = state()
    await assert.rejects(installCatalog(stage('New'), target, previous), /Refusing to overwrite/)
    assert.equal(state(), dirty)
    writeFileSync(file, original)
  }

  const mixed = join(target, fixture)
  writeFileSync(mixed, 'New')
  await assert.rejects(installCatalog(stage('New'), target, previous), /Refusing to overwrite/)
  assert.equal(readFileSync(mixed, 'utf8'), 'New')
  rmSync(mixed)
  await assert.rejects(installCatalog(stage('New'), target, previous), /Refusing to overwrite/)
  assert.throws(() => lstatSync(mixed), { code: 'ENOENT' })
  writeFileSync(mixed, 'Old')

  const sharedDir = join(target, 'shaders/shared')
  rmSync(sharedDir, { recursive: true })
  const incomplete = state()
  await assert.rejects(installCatalog(stage('New'), target, previous), /Refusing to overwrite/)
  assert.equal(state(), incomplete)
  assert.throws(() => lstatSync(sharedDir), { code: 'ENOENT' })
  await installCatalog(stage('Old'), target, unexpected)
  assert.equal(state(), before)

  const invalid = stage('Broken')
  writeFileSync(join(invalid, 'shaders/effects/synth/trial/definition.json'), '{}')
  await assert.rejects(installCatalog(invalid, target, previous), /Expected a catalogued 2.x/)
  assert.equal(state(), before)

  const { default: fs } = await import('node:fs')
  const copy = fs.copyFileSync
  const interrupted = t.mock.method(fs, 'copyFileSync', (from, to, flags) => {
    if (to === join(target, fixture) && from.endsWith(join('next', fixture))) throw new Error('interrupted install')
    return copy(from, to, flags)
  })
  try {
    await assert.rejects(installCatalog(stage('New'), target, previous), /interrupted install/)
  } finally {
    interrupted.mock.restore()
  }
  assert.equal(state(), before)
  assert.equal(lstatSync(join(target, wrapper)).ino, ino)

  await installCatalog(stage('New', 'Old'), target, previous)
  assert.equal(readFileSync(join(target, fixture), 'utf8'), 'New')
  assert.match(readFileSync(join(target, wrapper), 'utf8'), /New/)
  await installCatalog(stage('Next'), target, async function* () {
    yield stage('Intermediate')
    yield stage('Another', 'Old')
    yield stage('New', 'Old')
    assert.fail('matching a complete revision must finish the search')
  })
  assert.equal(readFileSync(join(target, shared), 'utf8'), 'Next')
  assert.equal(readFileSync(join(target, fixture), 'utf8'), 'Next')
  assert.match(readFileSync(join(target, wrapper), 'utf8'), /Next/)
})

test('Hub refresh preserves a concurrently recreated file and its predecessor backup', async t => {
  const { inputs, installCatalog } = await import('../scripts/prepare-hub-effects.mjs')
  const temp = mkdtempSync(join(tmpdir(), 'hub-refresh-race-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const target = join(temp, 'target')
  const stage = hubStage(temp, inputs)
  const fixture = 'shaders/tests/fixtures/w25/waves.json'
  const wrapper = 'shaders/effects/synth/trial/definition.js'
  const { default: fs } = await import('node:fs')
  await installCatalog(stage('Old'), target, () => [])
  const rename = fs.renameSync
  const file = join(target, fixture)
  let backup
  t.mock.method(fs, 'renameSync', (from, to) => {
    rename(from, to)
    if (from === file && to.endsWith(join('saved', fixture))) {
      backup = to
      writeFileSync(file, 'local edit')
    }
  })
  await assert.rejects(installCatalog(stage('New'), target, () => [stage('Old')]), /backup/)
  assert.equal(readFileSync(file, 'utf8'), 'local edit')
  assert.equal(readFileSync(backup, 'utf8'), 'Old')
  assert.match(readFileSync(join(target, wrapper), 'utf8'), /Old/)
})
