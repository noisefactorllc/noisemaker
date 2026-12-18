struct Uniforms {
    particleDepth: f32,
    time: f32,
    resolution: vec2<f32>,
    seed: i32,
    stateSize: i32,
    layoutMode: i32,
    attrition: f32,
    resetState: u32,
    diffuseActive: f32,
};

// Bindings: uniforms at 0, then textures consecutively (no samplers for textureLoad)
@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var rgbaTex: texture_2d<f32>;
@group(0) @binding(4) var inputTex: texture_2d<f32>;
@group(0) @binding(5) var diffuseTex: texture_2d<f32>;

struct Outputs {
    @location(0) outXYZ: vec4<f32>,
    @location(1) outVel: vec4<f32>,
    @location(2) outRGBA: vec4<f32>,
};

// Integer-based hash for cross-platform determinism
fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

fn hash2(seed: u32) -> vec2<f32> {
    return vec2<f32>(hash(seed), hash(seed + 1u));
}

fn volumePosition(slot: u32, cycle: u32) -> vec3f {
    // Decorrelate neighboring slots and stagger rebirths without moving survivors.
    let key = hash_uint(slot ^ hash_uint(u32(u.seed) + 73u) ^ cycle);
    let a = hash(key);
    let b = hash(key + 1u);
    let c = hash(key + 2u);
    let t = (f32(slot) + a) / f32(u.stateSize * u.stateSize);
    let tau = 6.28318530718;

    if (u.layoutMode <= 1) {
        // Split the slot bits across the axes. Every cell has exactly one occupant.
        let bits = firstLeadingBit(u32(u.stateSize)) * 2u;
        let nx = 1u << ((bits + 2u) / 3u);
        let ny = 1u << ((bits + 1u) / 3u);
        let nz = 1u << (bits / 3u);
        let cell = vec3f(f32(slot % nx), f32((slot / nx) % ny), f32(slot / (nx * ny)));
        // Stratification keeps adjacent candidates within sensing range.
        let offset = select(vec3f(a, b, c), vec3f(0.5), u.layoutMode == 1);
        return (cell + offset) / vec3f(f32(nx), f32(ny), f32(nz)) - vec3f(0.5);
    }
    if (u.layoutMode == 2 || u.layoutMode == 4) {
        // Uniform solid-angle samples and equal mass per unit volume.
        let h = a * 2.0 - 1.0;
        let r = sqrt(max(0.0, 1.0 - h * h));
        let ball = vec3f(r * cos(tau * b), r * sin(tau * b), h) * pow(c, 1.0 / 3.0);
        if (u.layoutMode == 2) { return ball * 0.09; }
        let groupKey = hash_uint(u32(u.seed) * 12345u + u32(t * 5.0) * 31u);
        let center = vec3f(hash(groupKey), hash(groupKey + 17u), hash(groupKey + 37u)) - vec3f(0.5);
        return center * 0.68 + ball * 0.14;
    }
    if (u.layoutMode == 3) {
        // A toroidal rim. Jitter neighboring slots to avoid angular banding at low density.
        let angle = tau * t + (hash(key + 3u) - 0.5) * 0.03;
        let tube = 0.058 * sqrt(c);
        let major = 0.356 + tube * cos(tau * b);
        return vec3f(major * cos(angle), major * sin(angle), tube * sin(tau * b));
    }
    if (u.layoutMode == 5) {
        // A tapered helix with a fine helical strand inside the larger coil.
        let phase = tau * (3.0 * t + hash(u32(u.seed)));
        let radius = 0.105 + 0.29 * t;
        let twist = phase * 5.0 + (b - 0.5) * 3.0;
        let width = 0.028 * sqrt(c);
        return vec3f(vec2f(cos(phase), sin(phase)) * (radius + width * cos(twist)),
            (t - 0.5) * 0.86 + width * sin(twist));
    }
    return vec3f(a, b, c) - vec3f(0.5);
}

@fragment
fn main(@builtin(position) coord: vec4<f32>) -> Outputs {
    let stateCoord = vec2<i32>(coord.xy);
    let uv = coord.xy / f32(u.stateSize);
    
    // Agent seed for random generation - compute early for attrition check
    let agentSeed = u32(stateCoord.x + stateCoord.y * u.stateSize) + u32(u.seed);
    
    // Read previous state using textureLoad (works in non-uniform control flow)
    let pPos = textureLoad(xyzTex, stateCoord, 0);
    let pVel = textureLoad(velTex, stateCoord, 0);
    let pCol = textureLoad(rgbaTex, stateCoord, 0);
    
    // Check if agent needs respawn
    // w component of xyz holds the "alive" flag, resetState forces respawn
    var needsRespawn = (u.resetState != 0u) || (pPos.w < 0.5) || (u.time < 0.01 && pPos.w == 0.0);
    
    // Attrition: per-frame random respawn chance
    // Use continuous time mixed with agent seed to decorrelate respawns
    if (!needsRespawn && u.attrition > 0.0) {
        // Mix time continuously into hash to avoid burst patterns
        // bitcast gives us full precision of time value
        let timeBits = bitcast<u32>(u.time);
        var check_seed = agentSeed * 1664525u + timeBits;
        check_seed = hash_uint(check_seed); // Extra mixing
        let respawnRand = f32(check_seed) / 4294967295.0;
        let attritionRate = u.attrition * 0.01; // 0-10% per frame
        if (respawnRand < attritionRate) {
            needsRespawn = true;
        }
    }
    
    if (!needsRespawn) {
        return Outputs(vec4f(pPos.xyz, 1.0), pVel, pCol);
    }

    let cycle = select(u32(fract(u.time) * 16777216.0), 0u, u.resetState != 0u || u.particleDepth <= 0.0);
    let rnd = hash2(agentSeed);
    var newPos = vec3f(0.0);
    if (u.particleDepth > 0.0) {
        let p = volumePosition(agentSeed - u32(u.seed), cycle);
        newPos = vec3f(p.xy + vec2f(0.5), p.z * u.particleDepth);
    } else if (u.layoutMode == 0) { // Random
        newPos = vec3<f32>(rnd, 0.0);
    } else if (u.layoutMode == 1) { // Grid
        newPos = vec3<f32>(uv, 0.0);
    } else if (u.layoutMode == 2) { // Center
        newPos = vec3<f32>(0.5 + (rnd - 0.5) * 0.1, 0.0);
    } else if (u.layoutMode == 3) { // Ring
        let angle = rnd.x * 6.28318;
        let radius = 0.3 + rnd.y * 0.1;
        newPos = vec3<f32>(0.5 + vec2<f32>(cos(angle), sin(angle)) * radius, 0.0);
    } else if (u.layoutMode == 4) { // Clusters
        // 5 random cluster centers based on seed
        let clusterSeed = u32(u.seed) * 12345u;
        let clusterId = floor(rnd.x * 5.0);
        let centerSeed = clusterSeed + u32(clusterId) * 31u;
        let center = vec2<f32>(hash(centerSeed), hash(centerSeed + 17u));
        // Agents spread around center with ~15% radius
        let r = hash(agentSeed + 2u) * 0.15;
        let a = hash(agentSeed + 3u) * 6.28318;
        newPos = vec3<f32>(center + vec2<f32>(cos(a), sin(a)) * r, 0.0);
        // Wrap to [0,1]
        newPos = vec3<f32>(fract(newPos.xy), 0.0);
    } else if (u.layoutMode == 5) { // Spiral
        // Archimedean spiral from center
        let t = rnd.x * 20.0;
        let r = t * 0.02;  // Spiral expands slowly
        let a = t * 6.28318;
        newPos = vec3<f32>(0.5 + vec2<f32>(cos(a), sin(a)) * r, 0.0);
        // Clamp to valid range
        newPos = vec3<f32>(clamp(newPos.xy, vec2<f32>(0.0), vec2<f32>(1.0)), 0.0);
    }
    
    // Sample color from diffuseTex when active, otherwise chained inputTex
    // Use textureLoad to avoid uniform control flow issue
    var sampledCol: vec4<f32>;
    if (u.diffuseActive > 0.5) {
        let dDims = textureDimensions(diffuseTex);
        let dCoord = clamp(vec2<i32>(newPos.xy * vec2<f32>(dDims)), vec2<i32>(0), vec2<i32>(dDims) - vec2<i32>(1));
        sampledCol = textureLoad(diffuseTex, dCoord, 0);
    } else {
        let texDims = textureDimensions(inputTex);
        let texCoord = clamp(vec2i(newPos.xy * vec2f(texDims)), vec2i(0), vec2i(texDims) - vec2i(1));
        sampledCol = textureLoad(inputTex, texCoord, 0);
    }
    // Use sampled color when diffuseTex is active or chained input has content (alpha > 0), otherwise white
    let newCol = select(vec4<f32>(1.0), sampledCol, u.diffuseActive > 0.5 || sampledCol.a > 0.0);
    
    // xyz.w is the emitter's birth marker for the whole step. The velocity
    // starts at rest, with a signed variation seed in w for this lifetime.
    let variation = hash((agentSeed + 101u) ^ cycle) - 0.5;
    return Outputs(vec4f(newPos, 2.0), vec4f(0.0, 0.0, 0.0, variation), newCol);
}
