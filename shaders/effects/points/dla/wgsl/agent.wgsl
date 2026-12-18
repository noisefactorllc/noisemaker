struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
    fieldActive: f32,
    diffuseActive: f32,
    deposit: f32,
    particleReset: i32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var velTex: texture_2d<f32>;
@group(0) @binding(3) var rgbaTex: texture_2d<f32>;
@group(0) @binding(4) var gridTex: texture_2d<f32>;
@group(0) @binding(5) var inputTex: texture_2d<f32>;
@group(0) @binding(6) var heightTex: texture_2d<f32>;
@group(0) @binding(7) var diffuseTex: texture_2d<f32>;
@group(0) @binding(8) var baseColorTex: texture_2d<f32>;
@group(0) @binding(9) var walkTex: texture_2d<f32>;

// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
fn lattice() -> vec3i {
    let canvas = vec2i(textureDimensions(gridTex));
    if (u.particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return vec3i(max(canvas / (4 * u.cellSpacing), vec2i(1)), 64);
        }
        return vec3i(max(canvas / (2 * u.cellSpacing), vec2i(1)), 16);
    }
    return vec3i(max(canvas / u.cellSpacing, vec2i(1)), 1);
}

// Remainder on a negative signed operand is not portable in GLSL ES.
fn torus(p: vec3i, dims: vec3i) -> vec3i {
    return (p + 256 * dims) % dims;
}

fn atlas(p: vec3i, dims: vec3i) -> vec2i {
    let columns = select(4, 8, dims.z == 64);
    return p.xy + vec2i(p.z % columns, p.z / columns) * dims.xy;
}

fn cellAt(p: vec3f, dims: vec3i) -> vec3i {
    var z: f32 = 0.0;
    if (dims.z > 1) { z = p.z / u.particleDepth + 0.5; }
    return clamp(vec3i(floor(vec3f(p.xy, z) * vec3f(dims))), vec3i(0), dims - vec3i(1));
}

// Jitter only within the cell. A settled grain stays put as the camera
// moves, and quantizing its position always recovers the same lattice site.
fn grain(cell: vec3i) -> vec3f {
    var v: u32 = (u32(cell.x) * 0x8da6b343u) ^ (u32(cell.y) * 0xd8163841u) ^ (u32(cell.z) * 0xcb1ab31fu);
    v = (v ^ (v >> 16u)) * 0x7feb352du;
    v = (v ^ (v >> 15u)) * 0x846ca68bu;
    v ^= v >> 16u;
    return vec3f(f32(v & 255u), f32((v >> 8u) & 255u), f32((v >> 16u) & 255u)) / 255.0;
}

// Nearby crystals screen one another from a broad overhead light.
fn exposure(cell: vec3i, dims: vec3i) -> f32 {
    var nearby: f32 = 0.0;
    var shade: f32 = 0.0;
    for (var z: i32 = -1; z <= 1; z++) {
        for (var y: i32 = -1; y <= 1; y++) {
            for (var x: i32 = -1; x <= 1; x++) {
                let q = torus(cell + vec3i(x, y, z), dims);
                if (textureLoad(gridTex, atlas(q, dims), 0).x > 0.0) {
                    nearby += 1.0;
                    shade += max(0.0, f32(2 * y + z - x));
                }
            }
        }
    }
    return clamp(1.32 - 0.082 * nearby - 0.065 * shade, 0.23, 1.0);
}

struct Outputs {
    @location(0) outXYZ: vec4f,
    @location(1) outVel: vec4f,
    @location(2) outRGBA: vec4f,
    @location(3) outBaseColor: vec4f,
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let slot = vec2i(fragCoord.xy);
    let xyz = textureLoad(xyzTex, slot, 0);
    let vel = textureLoad(velTex, slot, 0);
    var state: vec4f = textureLoad(walkTex, slot, 0);
    let along = select(0.0, state.z, state.w == 0.0);
    if (along > 0.0) {
        state = textureLoad(walkTex, vec2i(state.xy), 0);
        if (state.w >= 0.0 || state.w <= -65536.0) { state = vec4f(0.0); }
    }
    let dims = lattice();
    let cell = torus(vec3i(state.xyz), dims);
    var offset: vec3f = vec3f(0.5);
    if (dims.z > 1 && state.w < 0.0) { offset = mix(offset, grain(cell), 0.74); }
    var p: vec3f = (vec3f(cell) + offset) / vec3f(dims);
    if (along > 0.0 && state.w < 0.0) {
        let delta = vec3i(fract(state.xyz) * 4.0) - vec3i(1);
        let parent = torus(cell + delta, dims);
        let node = textureLoad(gridTex, atlas(parent, dims), 0);
        if (node.x == 0.0 || all(parent == cell) || node.z < min(-state.w, 1024.0)) {
            state = vec4f(0.0);
        } else {
            let end = vec3f(cell + delta) + mix(vec3f(0.5), grain(parent), 0.74);
            p = fract(mix(p, end / vec3f(dims), along));
        }
    }
    let z = (p.z - 0.5) * u.particleDepth;
    let start = cellAt(xyz.xyz, dims);
    let travel = (state.xyz - vec3f(start)) * vec3f(1.0, 1.0, u.particleDepth) / vec3f(dims);
    let respawn = state.w >= 8388608.0 || state.w == 0.0;
    let nextXYZ = select(vec4f(p.xy, z, xyz.w), vec4f(0.0), respawn);
    let moving = state.w > 0.0 && !respawn;
    let nextVel = vec4f(select(vec3f(0.0), travel * 60.0, moving), vel.w);

    // The full birth color remains independent of diffuse overrides,
    // opacity and contact age. Never feed presentation back into the walk.
    var base: vec4f = textureLoad(baseColorTex, slot, 0);
    if (u.particleReset != 0 || xyz.w > 1.5 || base.a == 0.0) { base = textureLoad(rgbaTex, slot, 0); }
    var color: vec4f = base;
    if (u.diffuseActive > 0.5) {
        let size = vec2i(textureDimensions(diffuseTex));
        color = textureLoad(diffuseTex, min(vec2i(p.xy * vec2f(size)), size - vec2i(1)), 0);
    }

    // Approximate Python's reverse insertion rank by contact age. Roots
    // mature first. A free walker stays faint against a grown branch.
    let age = max(0.0, -state.w);
    let maturity = age / (age + 23.0);
    let energy = min(1.0, u.deposit * (0.012 + 0.046 * maturity));
    let intensity = select(0.018, energy, state.w < 0.0);
    color *= select(intensity, 0.0, respawn || xyz.w < 0.5);
    if (along > 0.0) {
        color *= 0.48;
    } else if (dims.z > 1 && state.w < 0.0) {
        let light = exposure(cell, dims);
        color = vec4f(color.rgb * light, color.a);
    }
    return Outputs(nextXYZ, nextVel, color, base);
}
