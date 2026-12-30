import { STEPS_PER_SECOND } from './simulation-clock.js'

// Only continuous solvers exchange velocities in the emitter's normalized
// coordinates. Orbit sampling, lattice walks and explicit placements form
// boundaries, as do particle consumers and changes of emitter.
const solvers = new Set([
    'points.flow', 'points.physical', 'points.flock', 'points.life',
    'points.hydraulic', 'points.physarum', 'points.lenia'
])

// Evaluate from the uniforms used by the agent this tick, including live edits.
// Drag is the fraction of the remaining distance to terminal velocity covered
// per step. Compensate for that response when mixing with velocity fields.
// Bound the response time of an undamped force at one simulation second.
function pointMotionWeight(effect, u) {
    switch (effect) {
        case 'points.physical':
            if (!u.drag && (!u.energy || (!u.wind && !u.gravity && !u.wander))) return 0
            return 1 / Math.max(u.drag, 1 / STEPS_PER_SECOND)
        case 'points.flock':
            if (!u.boundaryMode && !u.separation && !u.alignment && !u.cohesion && !u.noiseWeight) return 0
            break
        case 'points.life':
            if (!u.boundaryMode && !u.attractionScale && !u.repulsionScale && !u.friction) return 0
            break
        case 'points.hydraulic':
            if (!u.inputWeight) return 0
            break
    }
    return 1
}

// Sample the same live control values as the solver, including automation.
export function bindPointMotion(pass, controls) {
    const { uniforms, weight, boundary } = pass.motionWeight
    uniforms[weight] = pointMotionWeight(pass.effectKey, controls)
    if (pass.effectKey === 'points.flock' || pass.effectKey === 'points.life') {
        uniforms[boundary] = Number(controls.boundaryMode)
    }
}

// Both solvers sample the same starting position and momentum. Combine
// velocity changes, never screen positions across a wrap seam. Fourth-root
// compression of the response-corrected impulse keeps a faster field from
// drowning out steering while preserving intentional strength differences.
// Intermediate folds carry their total weight in place of the birth seed.
// Regularize the near-rest response at Flow's minimum normalized stride.
const minimumSpeed = STEPS_PER_SECOND * 0.0001
const program = {
    fragment: `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D xyzTex, velTex, positionA, positionB, velocityA, velocityB;
uniform float weightA, weightB, particleDepth;
uniform int accumulated, finalStep, boundaryA, boundaryB, alreadyAdvanced;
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
    float wb = influence(b.xyz - vel.xyz, weightB);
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
        vec3 next = xyz.xyz + (v - consumed) / ${STEPS_PER_SECOND}.0;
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
    let wa = select(influence(a.xyz - vel.xyz, u.weightA), a.w, u.accumulated != 0);
    let wb = influence(b.xyz - vel.xyz, u.weightB);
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
    var next = xyz.xyz + (v - consumed) / ${STEPS_PER_SECOND}.0;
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
    const { outXYZ, outVel } = first.outputs
    const depth = first.scopedParams.particleDepth
    // Each candidate starts after the same preceding writer. Only the
    // change in velocity can contribute displacement after that point.
    const alreadyAdvanced = first.uniforms.particleAdvanced
    programs.pointMotion ??= { ...program }
    const pair = (name) => {
        const position = name + '_motionXYZ'
        const velocity = name + '_motionVel'
        specs[position] = { ...specs[outXYZ] }
        specs[velocity] = { ...specs[outVel] }
        return { outXYZ: position, outVel: velocity }
    }
    for (const agent of agents) {
        Object.assign(agent.outputs, pair(agent.nodeId))
        agent.uniforms.particleAdvanced = alreadyAdvanced
    }
    agents.sort((a, b) => a.effectKey < b.effectKey ? -1 : a.effectKey > b.effectKey ? 1 : 0)
    let left = agents[0].outputs
    const reducers = []
    for (let i = 1; i < agents.length; i++) {
        const agent = agents[i]
        const last = i === agents.length - 1
        const uniforms = {
            weightA: 1, weightB: 1, accumulated: Number(i > 1), finalStep: Number(last),
            alreadyAdvanced, boundaryA: 0, boundaryB: 0, particleDepth: first.uniforms.particleDepth, [depth]: first.uniforms[depth]
        }
        // The strongest active boundary rule wins: wrap, wall, then exit.
        // Intermediate positions carry that rule in their unused age channel.
        const bind = (source, weight, boundary) => {
            if (source.effectKey === 'points.physical') uniforms[boundary] = 2
            source.motionWeight = { uniforms, weight, boundary }
        }
        if (i === 1) bind(agents[0], 'weightA', 'boundaryA')
        bind(agent, 'weightB', 'boundaryB')
        const outputs = last ? { outXYZ, outVel } : pair(agent.nodeId + '_partial')
        reducers.push({
            id: agent.id + '_motion', program: 'pointMotion', type: 'render', drawBuffers: 2,
            inputs: {
                xyzTex: outXYZ, velTex: outVel,
                positionA: left.outXYZ, positionB: agent.outputs.outXYZ,
                velocityA: left.outVel, velocityB: agent.outputs.outVel
            },
            outputs, uniforms, scopedParams: { particleDepth: depth }
        })
        left = outputs
    }
    return reducers
}

// Image filters can change the driving field without advancing the particles.
// Pheromone deposits follow the resolved position, while density sampling
// sees the tick origin.
export function composePointMotion(passes, programs, specs, sceneDraws) {
    let expanded
    let draw = 0
    let added = 0
    const shiftDrawsBefore = index => {
        while (draw < (sceneDraws?.length ?? 0) && sceneDraws[draw].passIndex < index) {
            sceneDraws[draw++].passIndex += added
        }
    }
    for (let i = 0; i < passes.length;) {
        const start = i
        if (!solvers.has(passes[i].effectKey)) {
            if (expanded) expanded.push(passes[i])
            i++
            continue
        }
        const agents = []
        while (i < passes.length) {
            const pass = passes[i]
            if (!solvers.has(pass.effectKey)) {
                if (!pass.effectKey || pass.outputs.outXYZ || pass.scopedParams?.particleDepth ||
                    pass.inputs.xyzTex || pass.inputs.velTex) break
            } else if (pass.outputs.outXYZ && pass.outputs.outVel && pass.scopedParams?.particleDepth) {
                if (agents.length && pass.outputs.outXYZ !== agents[0].outputs.outXYZ) break
                agents.push(pass)
            }
            i++
        }
        if (agents.length < 2) {
            if (expanded) for (let j = start; j < i; j++) expanded.push(passes[j])
            continue
        }
        expanded ??= passes.slice(0, start)
        const deposits = []
        for (let j = start; j < i; j++) {
            const pass = passes[j]
            if (pass.effectKey === 'points.physarum' && pass.drawMode === 'points') deposits.push(pass)
            else expanded.push(pass)
        }
        const reducers = combine(agents, programs, specs)
        for (const pass of reducers) expanded.push(pass)
        for (const pass of deposits) expanded.push(pass)
        shiftDrawsBefore(i)
        added += reducers.length
    }
    if (!expanded) return
    shiftDrawsBefore(Infinity)
    passes.length = 0
    for (const pass of expanded) passes.push(pass)
}
