import { STEPS_PER_SECOND } from './simulation-clock.js'

// Only continuous solvers exchange velocities in the emitter's normalized
// coordinates. Orbit sampling, lattice walks and explicit placements form
// boundaries, as do particle consumers and changes of emitter.
const solvers = new Set()
    .add('points.flow').add('points.physical').add('points.flock')
    .add('points.life').add('points.hydraulic').add('points.physarum')
    .add('points.lenia')

const MAX_ARRAY_LENGTH = 0xFFFFFFFF
const SET_HAS = Set.prototype.has

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value) && !ArrayBuffer.isView(value)
}

function safeArrayLength(value) {
    if (!Array.isArray(value)) return -1
    const len = value.length
    return typeof len === 'number' && Number.isSafeInteger(len) && len >= 0 && len <= MAX_ARRAY_LENGTH ? len : -1
}

function appendOwnArrayItem(array, value) {
    Object.defineProperty(array, array.length, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function defineOwnIndex(array, index, value) {
    Object.defineProperty(array, index, {
        __proto__: null,
        value,
        writable: true,
        enumerable: true,
        configurable: true,
    })
}

function sortOwnArray(items, compare) {
    const out = []
    for (let i = 0; i < items.length; i++) {
        const item = items[i]
        let pos = out.length
        appendOwnArrayItem(out, item)
        while (pos > 0 && compare(out[pos - 1], item) > 0) {
            defineOwnIndex(out, pos, out[pos - 1])
            pos -= 1
        }
        defineOwnIndex(out, pos, item)
    }
    return out
}

function ownProp(obj, key) {
    return isRecord(obj) && Object.hasOwn(obj, key) ? obj[key] : undefined
}

function snapshotEntries(list) {
    const count = safeArrayLength(list)
    if (count < 0) throw new TypeError('Expected a motion list')
    const entries = []
    for (let i = 0; i < count; i++) {
        const entry = Object.hasOwn(list, i) ? list[i] : undefined
        if (!isRecord(entry)) throw new TypeError('Expected dense motion records')
        appendOwnArrayItem(entries, entry)
    }
    return entries
}

// Evaluate from the uniforms used by the agent this tick, including live edits.
// Drag is the fraction of the remaining distance to terminal velocity covered
// per step. Compensate for that response when mixing with velocity fields.
// Bound the response time of an undamped force at one simulation second.
function pointMotionWeight(effect, u, boundaryMode) {
    switch (effect) {
        case 'points.physical': {
            const drag = ownProp(u, 'drag') ?? 0
            if (!drag && (!ownProp(u, 'energy') || (!ownProp(u, 'wind') && !ownProp(u, 'gravity') && !ownProp(u, 'wander')))) return 0
            return 1 / Math.max(drag, 1 / STEPS_PER_SECOND)
        }
        case 'points.flock':
            if (!boundaryMode && !ownProp(u, 'separation') && !ownProp(u, 'alignment') &&
                !ownProp(u, 'cohesion') && !ownProp(u, 'noiseWeight')) return 0
            break
        case 'points.life':
            if (!boundaryMode && !ownProp(u, 'attractionScale') && !ownProp(u, 'repulsionScale') && !ownProp(u, 'friction')) return 0
            break
        case 'points.hydraulic':
            if (!ownProp(u, 'inputWeight')) return 0
            break
    }
    return 1
}

// Sample the same live control values as the solver, including automation.
export function bindPointMotion(pass, controls) {
    const motion = ownProp(pass, 'motionWeight')
    if (!isRecord(motion)) return
    const uniforms = ownProp(motion, 'uniforms')
    if (!isRecord(uniforms)) return
    const weight = ownProp(motion, 'weight')
    const boundary = ownProp(motion, 'boundary')
    const effect = ownProp(pass, 'effectKey')
    const usesBoundary = effect === 'points.flock' || effect === 'points.life'
    const mode = usesBoundary ? ownProp(controls, 'boundaryMode') ?? 0 : 0
    uniforms[weight] = pointMotionWeight(effect, controls, mode)
    if (usesBoundary) uniforms[boundary] = Number(mode)
}

// Both solvers sample the same starting position and momentum. Combine
// velocity changes, never screen positions across a wrap seam. Fourth-root
// compression of the response-corrected impulse keeps a faster field from
// drowning out steering while preserving intentional strength differences.
// Intermediate folds carry their total weight in place of the birth seed.
// A flat density field has no displacement. Taper its influence near zero,
// just as a coasting inertial solver has no new impulse to contribute.
// Regularize the near-rest response at Flow's minimum normalized stride.
const minimumSpeed = STEPS_PER_SECOND * 0.0001
const program = {
    fragment: `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D xyzTex, velTex, positionA, positionB, velocityA, velocityB;
uniform float weightA, weightB, particleDepth;
uniform int accumulated, accumulatedB, densityStep, finalStep, boundaryA, boundaryB, alreadyAdvanced;
layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;

float influence(vec3 delta, float weight) {
    float speed = max(length(delta) * weight, ${minimumSpeed});
    return weight * inversesqrt(speed * sqrt(speed));
}

void main() {
    ivec2 at = ivec2(gl_FragCoord.xy);
    vec4 xyz = texelFetch(xyzTex, at, 0);
    vec4 vel = texelFetch(velTex, at, 0);
    vec4 a = texelFetch(velocityA, at, 0);
    vec4 b = texelFetch(velocityB, at, 0);
    float wa = accumulated != 0 ? a.w : influence(a.xyz - vel.xyz, weightA);
    float wb = accumulatedB != 0 ? b.w : influence(b.xyz - vel.xyz, weightB);
    if (densityStep != 0 && wa > 0.0 && wb > 0.0) {
        wa *= smoothstep(0.0, ${minimumSpeed}, length(a.xyz - vel.xyz));
        wb *= smoothstep(0.0, ${minimumSpeed}, length(b.xyz));
    }
    float total = wa + wb;
    vec3 v = vel.xyz;
    if (wa > 0.0 && wb > 0.0) v = (a.xyz * wa + b.xyz * wb) / total;
    else if (wa > 0.0) v = a.xyz;
    else if (wb > 0.0) v = b.xyz;
    outVel = vec4(v, finalStep != 0 ? vel.w : total);
    vec4 pa = texelFetch(positionA, at, 0);
    int modeA = accumulated != 0 ? int(pa.w) : boundaryA;
    int mode = total == 0.0 ? max(modeA, boundaryB) : max(wa > 0.0 ? modeA : 0, wb > 0.0 ? boundaryB : 0);
    outXYZ = vec4(xyz.xyz, finalStep != 0 ? xyz.w : float(mode));
    if (xyz.w < 0.5 || (alreadyAdvanced != 0 && total == 0.0)) return;
    if (wa > 0.0 && wb == 0.0 && mode != 2) {
        outXYZ.xyz = pa.xyz;
    } else if (wb > 0.0 && wa == 0.0 && mode != 2) {
        outXYZ.xyz = texelFetch(positionB, at, 0).xyz;
    } else {
        vec3 consumed = alreadyAdvanced != 0 ? vel.xyz : vec3(0.0);
        float stride = densityStep != 0 && wa > 0.0 && wb > 0.0 ? total / sqrt(wa * wa + wb * wb) : 1.0;
        vec3 next = xyz.xyz + (v * stride - consumed) / ${STEPS_PER_SECOND}.0;
        if (wa > 0.0 && wb == 0.0) next = pa.xyz;
        if (wb > 0.0 && wa == 0.0) next = texelFetch(positionB, at, 0).xyz;
        float depth = particleDepth;
        if (depth <= 0.0) next.z = 0.0;
        if (mode == 2) {
            outXYZ.xyz = next;
            if (finalStep != 0 && (any(lessThan(next.xy, vec2(0.0))) || any(greaterThan(next.xy, vec2(1.0))) ||
                abs(next.z) > 0.5 * depth)) outXYZ.w = 0.0;
        } else if (mode == 1) {
            outXYZ.xyz = clamp(next, vec3(0.0, 0.0, -0.5 * depth), vec3(1.0, 1.0, 0.5 * depth));
        } else {
            outXYZ.xy = fract(next.xy);
            if (depth > 0.0) next.z = (fract(next.z / depth + 0.5) - 0.5) * depth;
            outXYZ.z = next.z;
        }
    }
}`,
    wgsl: `
struct Uniforms {
    weightA: f32,
    weightB: f32,
    particleDepth: f32,
    accumulated: i32,
    accumulatedB: i32,
    densityStep: i32,
    finalStep: i32,
    boundaryA: i32,
    boundaryB: i32,
    alreadyAdvanced: i32,
}
struct Outputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
}
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var positionA: texture_2d<f32>;
@group(0) @binding(4) var positionB: texture_2d<f32>;
@group(0) @binding(5) var velocityA: texture_2d<f32>;
@group(0) @binding(6) var velocityB: texture_2d<f32>;

fn influence(delta: vec3f, weight: f32) -> f32 {
    let speed = max(length(delta) * weight, ${minimumSpeed});
    return weight * inverseSqrt(speed * sqrt(speed));
}

@fragment
fn main(@builtin(position) pixel: vec4f) -> Outputs {
    let at = vec2i(pixel.xy);
    let xyz = textureLoad(xyzTex, at, 0);
    let vel = textureLoad(velTex, at, 0);
    let a = textureLoad(velocityA, at, 0);
    let b = textureLoad(velocityB, at, 0);
    var wa = select(influence(a.xyz - vel.xyz, u.weightA), a.w, u.accumulated != 0);
    var wb = select(influence(b.xyz - vel.xyz, u.weightB), b.w, u.accumulatedB != 0);
    if (u.densityStep != 0 && wa > 0.0 && wb > 0.0) {
        wa *= smoothstep(0.0, ${minimumSpeed}, length(a.xyz - vel.xyz));
        wb *= smoothstep(0.0, ${minimumSpeed}, length(b.xyz));
    }
    let total = wa + wb;
    var v = vel.xyz;
    if (wa > 0.0 && wb > 0.0) { v = (a.xyz * wa + b.xyz * wb) / total; }
    else if (wa > 0.0) { v = a.xyz; }
    else if (wb > 0.0) { v = b.xyz; }
    let result = vec4f(v, select(total, vel.w, u.finalStep != 0));
    let pa = textureLoad(positionA, at, 0);
    let modeA = select(u.boundaryA, i32(pa.w), u.accumulated != 0);
    let activeMode = max(select(0, modeA, wa > 0.0), select(0, u.boundaryB, wb > 0.0));
    let mode = select(activeMode, max(modeA, u.boundaryB), total == 0.0);
    let w = select(f32(mode), xyz.w, u.finalStep != 0);
    if (xyz.w < 0.5 || (u.alreadyAdvanced != 0 && total == 0.0)) { return Outputs(vec4f(xyz.xyz, w), result); }
    if (wa > 0.0 && wb == 0.0 && mode != 2) { return Outputs(vec4f(pa.xyz, w), result); }
    if (wb > 0.0 && wa == 0.0 && mode != 2) { return Outputs(vec4f(textureLoad(positionB, at, 0).xyz, w), result); }
    let consumed = select(vec3f(0.0), vel.xyz, u.alreadyAdvanced != 0);
    var stride = 1.0;
    if (u.densityStep != 0 && wa > 0.0 && wb > 0.0) { stride = total / sqrt(wa * wa + wb * wb); }
    var next = xyz.xyz + (v * stride - consumed) / ${STEPS_PER_SECOND}.0;
    if (wa > 0.0 && wb == 0.0) { next = pa.xyz; }
    if (wb > 0.0 && wa == 0.0) { next = textureLoad(positionB, at, 0).xyz; }
    let depth = u.particleDepth;
    if (depth <= 0.0) { next.z = 0.0; }
    if (mode == 2) {
        let outside = any(next.xy < vec2f(0.0)) || any(next.xy > vec2f(1.0)) || abs(next.z) > 0.5 * depth;
        return Outputs(vec4f(next, select(w, 0.0, outside && u.finalStep != 0)), result);
    }
    if (mode == 1) {
        let bounded = clamp(next, vec3f(0.0, 0.0, -0.5 * depth), vec3f(1.0, 1.0, 0.5 * depth));
        return Outputs(vec4f(bounded, w), result);
    }
    if (depth > 0.0) { next.z = (fract(next.z / depth + 0.5) - 0.5) * depth; }
    return Outputs(vec4f(fract(next.xy), next.z, w), result);
}`,
    fragmentEntryPoint: 'main'
}

// A motion pass reads the emitter and writes private candidates. Resolve in
// stable order so fused multiply-add rounding cannot turn into divergent
// trails. Color, birth data and private solver state stay in authored order.
function combine(agents, programs, specs) {
    const first = agents[0]
    const { outXYZ, outVel, depth } = first
    // Each candidate starts after the same preceding writer. Only the
    // change in velocity can contribute displacement after that point.
    const alreadyAdvanced = ownProp(first.uniforms, 'particleAdvanced')
    const particleDepth = ownProp(first.uniforms, 'particleDepth')
    const scopedDepth = depth === 'particleDepth' ? particleDepth : ownProp(first.uniforms, depth)
    programs.pointMotion ??= { ...program }
    const pair = (name) => {
        const position = name + '_motionXYZ'
        const velocity = name + '_motionVel'
        specs[position] = { ...specs[outXYZ] }
        specs[velocity] = { ...specs[outVel] }
        return { outXYZ: position, outVel: velocity }
    }
    for (let i = 0; i < agents.length; i++) {
        const agent = agents[i]
        agent.targets = pair(agent.nodeId)
        Object.assign(agent.outputs, agent.targets)
        agent.uniforms.particleAdvanced = alreadyAdvanced
    }
    const orderedAgents = sortOwnArray(agents, (a, b) => a.effectKey < b.effectKey ? -1 : a.effectKey > b.effectKey ? 1 : 0)
    const reducers = []
    // Lenia supplies a density-gradient displacement independent of advection.
    // Keep the mean for momentum, but normalize the two displacement weights
    // by their Euclidean norm so independent steps retain their combined energy.
    // Fold each family first so repeated fields never compound this correction.
    const merge = (left, right, densityStep = 0) => {
        const agent = orderedAgents[reducers.length + 1]
        const last = reducers.length === orderedAgents.length - 2
        const uniforms = {
            weightA: 1, weightB: 1, finalStep: Number(last), densityStep,
            accumulated: Number(!Object.hasOwn(left, 'pass')), accumulatedB: Number(!Object.hasOwn(right, 'pass')),
            alreadyAdvanced, boundaryA: 0, boundaryB: 0, particleDepth, [depth]: scopedDepth
        }
        // The strongest active boundary rule wins: wrap, wall, then exit.
        // Intermediate positions carry that rule in their unused age channel.
        const bind = (source, weight, boundary) => {
            if (source.effectKey === 'points.physical') uniforms[boundary] = 2
            source.pass.motionWeight = { uniforms, weight, boundary }
        }
        if (!uniforms.accumulated) bind(left, 'weightA', 'boundaryA')
        if (!uniforms.accumulatedB) bind(right, 'weightB', 'boundaryB')
        const outputs = last ? { outXYZ, outVel } : pair(agent.nodeId + '_partial')
        appendOwnArrayItem(reducers, {
            id: ownProp(agent.pass, 'id') + '_motion', program: 'pointMotion', type: 'render', drawBuffers: 2,
            inputs: {
                xyzTex: outXYZ, velTex: outVel,
                positionA: left.targets.outXYZ, positionB: right.targets.outXYZ,
                velocityA: left.targets.outVel, velocityB: right.targets.outVel
            },
            outputs, uniforms, scopedParams: { particleDepth: depth }
        })
        return { targets: outputs }
    }
    const density = []
    const motion = []
    for (let i = 0; i < orderedAgents.length; i++) {
        const agent = orderedAgents[i]
        if (agent.effectKey === 'points.lenia') appendOwnArrayItem(density, agent)
        else appendOwnArrayItem(motion, agent)
    }
    const fold = (group) => {
        let acc = group[0]
        for (let i = 1; i < group.length; i++) acc = merge(acc, group[i])
        return acc
    }
    if (density.length && motion.length) merge(fold(motion), fold(density), 1)
    else fold(orderedAgents)
    return reducers
}

// A boundary pass ends the current group and can also start the next one.
// Read its target once so both decisions refer to the same emitter.
function motionEntry(pass) {
    const effectKey = ownProp(pass, 'effectKey')
    if (!SET_HAS.call(solvers, effectKey)) return { effectKey }
    const outputs = ownProp(pass, 'outputs')
    const outXYZ = ownProp(outputs, 'outXYZ')
    const outVel = ownProp(outputs, 'outVel')
    const depth = ownProp(ownProp(pass, 'scopedParams'), 'particleDepth')
    if (!outXYZ || !outVel || !depth) return { effectKey }
    return {
        pass, effectKey, outputs, outXYZ, outVel, depth,
        nodeId: ownProp(pass, 'nodeId'), uniforms: ownProp(pass, 'uniforms')
    }
}

// Image filters can change the driving field without advancing the particles.
// Pheromone deposits follow the resolved position, while density sampling
// sees the tick origin.
export function composePointMotion(passes, programs, specs, sceneDraws) {
    const steps = snapshotEntries(passes)
    const draws = snapshotEntries(sceneDraws ?? [])
    const entries = []
    for (let i = 0; i < steps.length; i++) appendOwnArrayItem(entries, motionEntry(steps[i]))
    const indices = []
    for (let i = 0; i < draws.length; i++) appendOwnArrayItem(indices, ownProp(draws[i], 'passIndex'))
    let expanded
    let draw = 0
    let added = 0
    const shiftDrawsBefore = index => {
        while (draw < draws.length && indices[draw] < index) {
            draws[draw].passIndex = indices[draw] + added
            draw++
        }
    }
    for (let i = 0; i < steps.length;) {
        const start = i
        if (!SET_HAS.call(solvers, entries[i].effectKey)) {
            if (expanded) appendOwnArrayItem(expanded, steps[i])
            i++
            continue
        }
        const agents = []
        while (i < steps.length) {
            const pass = steps[i]
            const entry = entries[i]
            if (!SET_HAS.call(solvers, entry.effectKey)) {
                if (!entry.effectKey || ownProp(ownProp(pass, 'outputs'), 'outXYZ') ||
                    ownProp(ownProp(pass, 'scopedParams'), 'particleDepth')) break
                const inputs = ownProp(pass, 'inputs')
                if (ownProp(inputs, 'xyzTex') || ownProp(inputs, 'velTex')) break
            } else if (Object.hasOwn(entry, 'pass')) {
                if (agents.length && entry.outXYZ !== agents[0].outXYZ) break
                appendOwnArrayItem(agents, entry)
            }
            i++
        }
        if (agents.length < 2) {
            if (expanded) for (let j = start; j < i; j++) appendOwnArrayItem(expanded, steps[j])
            continue
        }
        if (!expanded) {
            expanded = []
            for (let j = 0; j < start; j++) appendOwnArrayItem(expanded, steps[j])
        }
        const deposits = []
        for (let j = start; j < i; j++) {
            const pass = steps[j]
            if (entries[j].effectKey === 'points.physarum' && ownProp(pass, 'drawMode') === 'points') appendOwnArrayItem(deposits, pass)
            else appendOwnArrayItem(expanded, pass)
        }
        const reducers = combine(agents, programs, specs)
        for (let r = 0; r < reducers.length; r++) appendOwnArrayItem(expanded, reducers[r])
        for (let d = 0; d < deposits.length; d++) appendOwnArrayItem(expanded, deposits[d])
        shiftDrawsBefore(i)
        added += reducers.length
    }
    if (!expanded) return
    shiftDrawsBefore(Infinity)
    passes.length = expanded.length
    for (let i = 0; i < expanded.length; i++) defineOwnIndex(passes, i, expanded[i])
}
