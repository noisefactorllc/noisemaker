// Strange Attractors Agent Shader
// Updates particle positions based on attractor dynamics

struct Uniforms {
    particleDepth: f32,
    diffuseActive: f32,
    time: f32,
    resolution: vec2<f32>,
    seed: i32,
    attractor: i32,
    speed: f32,
};

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(3) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(7) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise.
fn baseColor(coord: vec2i, col: vec4f) -> vec4f {
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, col, kept.a == 0.0);
}

fn keptBaseColor(base: vec4f) -> vec4f {
    return select(vec4f(0.0), vec4f(base.rgb, max(base.a, 1.0 / 255.0)), u.diffuseActive > 0.5);
}


struct Outputs {
    @location(0) outXYZ: vec4<f32>,
    @location(1) outVel: vec4<f32>,
    @location(2) outRGBA: vec4<f32>,
    @location(3) baseColor: vec4<f32>,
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

// Lorenz attractor (classic butterfly)
fn lorenz(p: vec3<f32>) -> vec3<f32> {
    let sigma = 10.0;
    let rho = 28.0;
    let beta = 8.0 / 3.0;
    return vec3<f32>(
        sigma * (p.y - p.x),
        p.x * (rho - p.z) - p.y,
        p.x * p.y - beta * p.z
    );
}

// Rössler attractor (spiral)
fn rossler(p: vec3<f32>) -> vec3<f32> {
    let a = 0.2;
    let b = 0.2;
    let c = 5.7;
    return vec3<f32>(
        -p.y - p.z,
        p.x + a * p.y,
        b + p.z * (p.x - c)
    );
}

// Aizawa attractor (torus-like)
fn aizawa(p: vec3<f32>) -> vec3<f32> {
    let a = 0.95;
    let b = 0.7;
    let c = 0.6;
    let d = 3.5;
    let e = 0.25;
    let f = 0.1;
    return vec3<f32>(
        (p.z - b) * p.x - d * p.y,
        d * p.x + (p.z - b) * p.y,
        c + a * p.z - (p.z * p.z * p.z) / 3.0 - (p.x * p.x + p.y * p.y) * (1.0 + e * p.z) + f * p.z * p.x * p.x * p.x
    );
}

// Thomas attractor (cyclically symmetric)
fn thomas(p: vec3<f32>) -> vec3<f32> {
    let b = 0.208186;
    return vec3<f32>(
        sin(p.y) - b * p.x,
        sin(p.z) - b * p.y,
        sin(p.x) - b * p.z
    );
}

// Halvorsen attractor (3-fold symmetric)
fn halvorsen(p: vec3<f32>) -> vec3<f32> {
    let a = 1.89;
    return vec3<f32>(
        -a * p.x - 4.0 * p.y - 4.0 * p.z - p.y * p.y,
        -a * p.y - 4.0 * p.z - 4.0 * p.x - p.z * p.z,
        -a * p.z - 4.0 * p.x - 4.0 * p.y - p.x * p.x
    );
}

// Chen attractor (double scroll)
fn chen(p: vec3<f32>) -> vec3<f32> {
    let a = 40.0;
    let b = 3.0;
    let c = 28.0;
    return vec3<f32>(
        a * (p.y - p.x),
        (c - a) * p.x - p.x * p.z + c * p.y,
        p.x * p.y - b * p.z
    );
}

// Dadras attractor (4-wing)
fn dadras(p: vec3<f32>) -> vec3<f32> {
    let a = 3.0;
    let b = 2.7;
    let c = 1.7;
    let d = 2.0;
    let e = 9.0;
    return vec3<f32>(
        p.y - a * p.x + b * p.y * p.z,
        c * p.y - p.x * p.z + p.z,
        d * p.x * p.y - e * p.z
    );
}

fn derivative(p: vec3<f32>, attractorType: i32) -> vec3<f32> {
    var dp: vec3<f32>;
    if (attractorType == 0) { dp = lorenz(p); }
    else if (attractorType == 1) { dp = rossler(p); }
    else if (attractorType == 2) { dp = aizawa(p); }
    else if (attractorType == 3) { dp = thomas(p); }
    else if (attractorType == 4) { dp = halvorsen(p); }
    else if (attractorType == 5) { dp = chen(p); }
    else { dp = dadras(p); }
    
    return dp;
}

@fragment
fn main(@builtin(position) fragCoord: vec4<f32>) -> Outputs {
    let coord = vec2<i32>(fragCoord.xy);
    let texSize = textureDimensions(xyzTex, 0);
    let stateSize = i32(texSize.x);
    
    // Read current state
    let pos = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let col = textureLoad(rgbaTex, coord, 0);
    
    let agentSeed = u32(coord.x + coord.y * stateSize) + u32(u.seed);
    
    if (pos.w < 0.5) { return Outputs(pos, vel, col, keptBaseColor(baseColor(coord, col))); }

    // Integrate in each system's natural units. The common position
    // remains centered for the renderer and for downstream behaviors.
    let volume = u.particleDepth > 0.0;
    let dt = u.speed * 0.01;
    var restart = pos.w > 1.5;
    var nextPos: vec3f;
    if (volume) {
        var center: vec3f;
        var span: f32;
        var origin: vec3f;
        var extent: vec3f;
        if (u.attractor == 0) { // Lorenz
            center = vec3f(0.0, 0.0, 25.0);
            span = 65.0;
            origin = center;
            extent = vec3f(20.0, 20.0, 30.0);
        } else if (u.attractor == 1) { // Rossler
            center = vec3f(0.0, 0.0, 10.0);
            span = 40.0;
            origin = vec3f(0.0, 0.0, 2.0);
            extent = vec3f(16.0, 16.0, 4.0);
        } else if (u.attractor == 2) { // Aizawa
            center = vec3f(0.0, 0.0, 0.5);
            span = 4.0;
            origin = center;
            extent = vec3f(1.4, 1.4, 1.4);
        } else if (u.attractor == 3) { // Thomas
            center = vec3f(0.0, 0.0, 0.0);
            span = 10.0;
            origin = center;
            extent = vec3f(7.0, 7.0, 7.0);
        } else if (u.attractor == 4) { // Halvorsen
            center = vec3f(-2.0, -2.0, -2.0);
            span = 24.0;
            origin = vec3f(-1.0, -1.0, -1.0);
            extent = vec3f(5.0, 5.0, 5.0);
        } else if (u.attractor == 5) { // Chen
            center = vec3f(0.0, 0.0, 26.0);
            span = 78.0;
            origin = vec3f(0.0, 0.0, 25.0);
            extent = vec3f(20.0, 20.0, 30.0);
        } else { // Dadras
            center = vec3f(0.0, 0.0, 0.0);
            span = 36.0;
            origin = center;
            extent = vec3f(7.0, 7.0, 7.0);
        }
        let offset = vec3f(0.5, 0.5, 0.0);
        let unit = vec3f(1.0, 1.0, u.particleDepth);
        let local = (pos.xyz - offset) / unit;
        var p = origin + local * extent;
        if (!restart) {
            // Midpoint integration keeps the fast attractors stable.
            let previous = center + local * span;
            let mid = previous + derivative(previous, u.attractor) * (dt * 0.5);
            p = previous + derivative(mid, u.attractor) * dt;
        }
        if (!(length(p - center) <= 2.0 * span)) {
            let key = agentSeed + u32(fract(u.time) * 1000.0);
            p = origin + (vec3f(hash(key), hash(key + 1u), hash(key + 2u)) - vec3f(0.5)) * extent;
            restart = true;
        }
        nextPos = offset + (p - center) / span * unit;
    } else {
        nextPos = pos.xyz + derivative(pos.xyz, u.attractor) * dt;
        restart = restart || !(length(nextPos) <= 1000.0);
        if (restart) {
            let key = agentSeed + u32(fract(u.time) * 1000.0);
            nextPos = vec3f((hash(key) - 0.5) * 20.0, (hash(key + 1u) - 0.5) * 20.0, hash(key + 2u) * 30.0 + 10.0);
        }
    }
    var velocity = (nextPos - pos.xyz) * 60.0;
    if (restart) { velocity = vec3f(0.0); }
    let base = select(baseColor(coord, col), col, pos.w > 1.5);
    return Outputs(vec4f(nextPos, pos.w), vec4f(velocity, vel.w),
        select(base, selectedDiffuse(fract(nextPos.xy)), u.diffuseActive > 0.5), keptBaseColor(base));
}
