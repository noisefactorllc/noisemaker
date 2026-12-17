// DLA - Agent Walk Pass (Common Agent Architecture)
// Reads agent state from pointsEmit, performs random walk, detects sticking

struct Uniforms {
    particleDepth: f32,
    diffuseActive: f32,
    stride: f32,
    inputWeight: f32,
    fieldActive: f32,
    attrition: f32,
    stateSize: i32,
}

struct VertexOutput {
    @builtin(position) position: vec4<f32>,
    @location(0) uv: vec2<f32>,
}

struct FragmentOutputs {
    @location(0) outXYZ: vec4<f32>,
    @location(1) outVel: vec4<f32>,
    @location(2) outRGBA: vec4<f32>,
    @location(3) baseColor: vec4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(8) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// This private texture keeps a byte-exact RGBA pair in each of RG,
// a walk seed or negative attachment flag in B and a contact pulse in A.
// Nonpositive R means no saved tint. Transparent black is valid data.
fn saveWalk(base: vec4f, seed: f32, contact: bool) -> vec4f {
    let bytes = floor(base * 255.0 + 0.5);
    let packed = bytes.rb * 256.0 + bytes.ga;
    return vec4f(select(vec2f(0.0), packed + vec2f(1.0), u.diffuseActive > 0.5), seed, select(0.0, 1.0, contact));
}

fn savedColor(state: vec4f) -> vec4f {
    let high = floor((state.rg - vec2f(1.0)) / 256.0);
    let low = state.rg - vec2f(1.0) - high * 256.0;
    return vec4f(high.x, low.x, high.y, low.y) / 255.0;
}

@group(0) @binding(4) var gridTex: texture_2d<f32>;
@group(0) @binding(5) var inputTex: texture_2d<f32>;
@group(0) @binding(7) var heightTex: texture_2d<f32>;

// Integer-based hash for deterministic randomness
fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

// Each draw starts from the binary32 bits of the previous unit sample.
// Normalize the mantissa in integers, including the exact zero case.
fn unitBits(bits: u32) -> u32 {
    var mantissa = bits & 0x007fffffu;
    if (mantissa == 0u) {
        return 0u;
    }
    var exponent = 127u;
    while (mantissa < 0x00800000u) {
        mantissa <<= 1u;
        exponent -= 1u;
    }
    return (exponent << 23u) | (mantissa & 0x007fffffu);
}

fn randBits(bits: u32) -> u32 {
    let inner = hash_uint(unitBits(bits));
    return hash_uint(inner + 1u);
}

fn toUnit(bits: u32) -> f32 {
    return bitcast<f32>((bits & 0x007FFFFFu) | 0x3F800000u) - 1.0;
}

fn directionFor(bits: u32) -> vec2<f32> {
    let theta = toUnit(bits) * 6.28318530718;
    return vec2<f32>(cos(theta), sin(theta));
}

fn wrap01(v: vec2<f32>) -> vec2<f32> {
    // A tiny negative value can round up to one after fract.
    return min(fract(v), vec2f(0.99999994));
}

fn sampleGrid(uv: vec2<f32>) -> f32 {
    let dims = vec2<f32>(textureDimensions(gridTex));
    let coord = min(vec2i(wrap01(uv) * dims), vec2i(dims) - 1);
    return textureLoad(gridTex, coord, 0).a;
}

fn neighborhood(uv: vec2<f32>, radius: f32) -> f32 {
    let dims = vec2<f32>(textureDimensions(gridTex));
    let texel = radius / dims;
    var accum = 0.0;
    accum += sampleGrid(uv);
    accum += sampleGrid(uv + vec2<f32>(texel.x, 0.0));
    accum += sampleGrid(uv - vec2<f32>(texel.x, 0.0));
    accum += sampleGrid(uv + vec2<f32>(0.0, texel.y));
    accum += sampleGrid(uv - vec2<f32>(0.0, texel.y));
    return accum * 0.2;
}

// Index the same private accumulation image as a stack of Z slices.
// Address voxel centers so odd dimensions do not mix adjacent slices.
fn voxel(pos: vec3f) -> f32 {
    let size = max(floor(vec2f(textureDimensions(gridTex)) * 0.25), vec2f(1.0));
    let layer = min(floor(fract(pos.z / u.particleDepth + 0.5) * 16.0), 15.0);
    let tile = vec2f(layer - 4.0 * floor(layer * 0.25), floor(layer * 0.25));
    let coord = vec2i(tile * size + min(floor(fract(pos.xy) * size), size - 1.0));
    return textureLoad(gridTex, coord, 0).a;
}

fn adjacent(p: vec3f, pitch: vec2f) -> f32 {
    let x = vec3f(pitch.x, 0.0, 0.0);
    let y = vec3f(0.0, pitch.y, 0.0);
    let z = vec3f(0.0, 0.0, u.particleDepth / 16.0);
    return max(max(voxel(p + x), voxel(p - x)),
        max(max(voxel(p + y), voxel(p - y)), max(voxel(p + z), voxel(p - z))));
}

@fragment
fn main(in: VertexOutput) -> FragmentOutputs {
    let coord = vec2<i32>(in.position.xy);
    let stateDims = textureDimensions(xyzTex);
    
    // Read input state from pipeline (from pointsEmit)
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let state = textureLoad(baseColorTex, coord, 0);
    let base = select(savedColor(state), rgba, xyz.w > 1.5 || state.r <= 0.0);
    
    // Extract state
    var pos = xyz.xy;
    let alive = xyz.w;
    
    // Resume the same unsigned sequence after a step, irrespective of
    // upstream momentum. Recycled slots start a fresh walk.
    let agentId = u32(coord.x + coord.y * i32(stateDims.x));
    let seed = select(state.b, hash(agentId) + 0.001, alive > 1.5 || state.b <= 0.0);
    var seedBits = hash_uint(agentId * 31u + bitcast<u32>(seed));
    if (alive < 0.5) {
        return FragmentOutputs(vec4f(xyz.xyz, 0.0), vel, rgba, saveWalk(base, 0.0, false));
    }

    // Grid dimensions for step size
    let gridDims = vec2<f32>(textureDimensions(gridTex));
    let spatial = u.particleDepth > 0.0 && min(gridDims.x, gridDims.y) >= 4.0;
    // A contact stays in the point stream while its voxel is occupied.
    // Its deposit pulse lasts one tick, so the field can still decay.
    if (spatial && alive < 1.5 && state.b < 0.0) {
        let held = voxel(xyz.xyz) > 0.05;
        return FragmentOutputs(vec4f(xyz.xyz, select(0.0, alive, held)), vec4f(0.0, 0.0, 0.0, vel.w),
            select(base, selectedDiffuse(pos), u.diffuseActive > 0.5), saveWalk(base, -1.0, false));
    }
    let cell = 1.0 / max(floor(gridDims * 0.25), vec2f(1.0));
    let texel = select(1.0, 4.0, spatial) / max(gridDims.x, gridDims.y);
    var local: f32;
    if (spatial) { local = adjacent(xyz.xyz, cell); }
    else { local = neighborhood(pos, 2.0); }
    let proximity = smoothstep(0.015, 0.12, local);
    
    // Random direction for walk (each draw advances the seed state)
    seedBits = randBits(seedBits);
    let randomDir = directionFor(seedBits);
    
    // Input-weighted direction
    let inputW = u.inputWeight / 100.0;
    var lift = 0.0;
    var stepDir = randomDir;
    if (inputW > 0.0) {
        let inputDims = select(textureDimensions(inputTex), textureDimensions(heightTex), u.fieldActive > 0.5);
        let inputCoord = min(vec2i(wrap01(pos) * vec2f(inputDims)), vec2i(inputDims) - 1);
        var inputVal: vec4f;
        if (u.fieldActive > 0.5) { inputVal = textureLoad(heightTex, inputCoord, 0); }
        else { inputVal = textureLoad(inputTex, inputCoord, 0); }
        var inputDir = inputVal.xy * 2.0 - 1.0;
        if (spatial) {
            // The height field supplies a scalar elevation in a volume.
            let level = dot(inputVal.rgb, vec3f(0.2126, 0.7152, 0.0722));
            lift = clamp(2.0 * (level - 0.5 - xyz.z / u.particleDepth), -1.0, 1.0);
            let angle = level * 6.28318530718;
            inputDir = vec2f(cos(angle), sin(angle));
        }
        if (length(inputDir) > 0.01) {
            inputDir = normalize(inputDir);
            let biased = mix(randomDir, inputDir, inputW);
            if (length(biased) > 0.00001) { stepDir = normalize(biased); }
        }
    }
    
    // Step size: slow down near structure for finer aggregation
    let stepSize = (u.stride / 10.0) * texel * mix(3.0, 0.5, proximity);
    
    // Add wander jitter
    seedBits = randBits(seedBits);
    stepDir += directionFor(seedBits) * 0.3;
    stepDir = normalize(stepDir);
    
    var elevation = 0.0f;
    if (u.particleDepth > 0.0) { elevation = mix(toUnit(hash_uint(seedBits ^ 0x63d83595u)) * 2.0 - 1.0, lift, inputW); }
    let delta = vec3f(stepDir * sqrt(max(0.0, 1.0 - elevation * elevation)), elevation) * stepSize;
    let candidate = wrap01(pos + delta.xy);
    var z = 0.0f;
    if (u.particleDepth > 0.0) {
        z = (min(fract((xyz.z + delta.z) / u.particleDepth + 0.5), 0.99999994) - 0.5) * u.particleDepth;
    }

    var stuck: bool;
    if (spatial) {
        let next = vec3f(candidate, z);
        stuck = voxel(next) < 0.5 && adjacent(next, cell) > 0.3;
    } else {
        stuck = sampleGrid(candidate) < 0.5 && neighborhood(candidate, 1.0) > 0.3;
    }
    
    // Attrition: random respawn (0-10 scale → 0-0.1)
    var needsRespawn = false;
    if (u.attrition > 0.0) {
        let attritionRate = u.attrition * 0.01;
        seedBits = randBits(seedBits);
        if (toUnit(seedBits) < attritionRate) {
            needsRespawn = true;
        }
    }
    
    let attached = stuck && spatial;
    let status = select(alive, 0.0, !attached && (stuck || needsRespawn));
    let motion = select(delta * 60.0, vec3f(0.0), attached);
    let nextSeed = select(toUnit(seedBits), -1.0, attached);
    return FragmentOutputs(vec4f(candidate, z, status), vec4f(motion, vel.w),
        select(base, selectedDiffuse(candidate), u.diffuseActive > 0.5), saveWalk(base, nextSeed, stuck));
}
