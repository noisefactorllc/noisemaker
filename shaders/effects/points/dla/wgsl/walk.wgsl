struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
    fieldActive: f32,
    stride: i32,
    inputWeight: f32,
    attrition: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var walkTex: texture_2d<f32>;
@group(0) @binding(2) var gridTex: texture_2d<f32>;
@group(0) @binding(3) var reachTex: texture_2d<f32>;
@group(0) @binding(4) var velTex: texture_2d<f32>;
@group(0) @binding(5) var inputTex: texture_2d<f32>;
@group(0) @binding(6) var heightTex: texture_2d<f32>;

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

fn nearCluster(p: vec3i, dims: vec3i) -> bool {
    let height = dims.y;
    if (dims.z > 1) {
        // A radius of eight spans the previous, current and following
        // packed bytes. Test only the bits in the walker's Z interval.
        let groups = dims.z / 8;
        let bits = 0x1ffffu << u32(p.z % 8);
        for (var k: i32 = 0; k < 3; k++) {
            let group = (p.z / 8 + groups + k - 1) % groups;
            let origin = vec2i(group % 2, group / 2) * dims.xy;
            let windowBits = (bits >> u32(8 * k)) & 255u;
            for (var dy: i32 = -8; dy <= 8; dy++) {
                let q = origin + vec2i(p.x, (p.y + dy + 8 * height) % height);
                let row = u32(round(textureLoad(reachTex, q, 0).x * 255.0));
                if ((row & windowBits) != 0u) { return true; }
            }
        }
        return false;
    }
    for (var dy: i32 = -8; dy <= 8; dy++) {
        let y = p.y + dy;
        let line = textureLoad(reachTex, vec2i(p.x, (y + height * 8) % height), 0);
        if (line.x > 0.0 || (line.y > 0.0 && y >= 0 && y < height)) { return true; }
    }
    return false;
}

fn mixBits(v: u32) -> u32 {
    let a = (v ^ (v >> 16u)) * 0x7feb352du;
    let b = (a ^ (a >> 15u)) * 0x846ca68bu;
    return b ^ (b >> 16u);
}

fn offsetFor(key: u32, radius: i32) -> i32 {
    return i32(mixBits(key) % u32(2 * radius + 1)) - radius;
}

fn heightAt(p: vec2f) -> f32 {
    var color: vec4f;
    if (u.fieldActive > 0.5) {
        let size = vec2i(textureDimensions(heightTex));
        color = textureLoad(heightTex, min(vec2i(p * vec2f(size)), size - vec2i(1)), 0);
    } else {
        let size = vec2i(textureDimensions(inputTex));
        color = textureLoad(inputTex, min(vec2i(p * vec2f(size)), size - vec2i(1)), 0);
    }
    return clamp(dot(color.rgb, vec3f(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
}

// At attachment, choose a neighbor that was already present before this
// iteration. Keep the direction in exact quarter cells in the private state.
fn parentOffset(cell: vec3i, dims: vec3i) -> vec3f {
    var parent: vec3i = vec3i(0);
    var best: f32 = 0.0;
    for (var z: i32 = -1; z <= 1; z++) {
        for (var y: i32 = -1; y <= 1; y++) {
            for (var x: i32 = -1; x <= 1; x++) {
                let d = vec3i(x, y, z);
                let q = torus(cell + d, dims);
                let age = textureLoad(gridTex, atlas(q, dims), 0).z;
                let priority = 4.0 - dot(vec3f(d), vec3f(d)) + min(0.99, age * 0.001);
                if (age > 1.0 && priority > best) {
                    best = priority;
                    parent = d;
                }
            }
        }
    }
    return (vec3f(parent) + vec3f(1.0)) * 0.25;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let slot = vec2i(fragCoord.xy);
    let state = textureLoad(walkTex, slot, 0);
    if (state.w == 0.0 || state.w >= 8388608.0) { return state; }
    let dims = lattice();
    let cell = torus(vec3i(state.xyz), dims);
    let node = textureLoad(gridTex, atlas(cell, dims), 0);
    let owner = vec2i(node.xy) - vec2i(1);
    if (owner.x >= 0) {
        // All occurrences stop, but only one slot draws the occupied cell.
        if (!all(owner == slot)) { return vec4f(state.xyz, 8388609.0); }
        if (state.w <= -65536.0) { return vec4f(state.xyz, select(-65537.0, -65536.0, node.w > 0.0)); }
        if (state.w > 0.0 && dims.z > 1) {
            return vec4f(vec3f(cell) + parentOffset(cell, dims), -1.0);
        }
        let age = min(65535.0, 1.0 + max(0.0, -state.w));
        return vec4f(state.xyz, -age);
    }

    // An expired contact is absent from both the grid and the renderer.
    if (state.w < 0.0) { return vec4f(state.xyz, 8388608.0); }

    // Step only after all contacts have expanded the neighborhood. A
    // separate integer draw per axis includes diagonal and stationary moves.
    let radius = select(u.stride, 1, nearCluster(cell, dims));
    let pool = vec2i(textureDimensions(walkTex));
    let id = u32(slot.x + slot.y * pool.x);
    let seed = u32(clamp(textureLoad(velTex, slot, 0).w + 0.5, 0.0, 1.0) * 65535.0);
    let key = mixBits(id ^ (seed * 0x9e3779b9u)) ^ (u32(max(1.0, state.w)) * 0x85ebca6bu);
    var jump: vec3i = vec3i(offsetFor(key, radius), offsetFor(key + 1u, radius), 0);
    if (dims.z > 1) { jump.z = offsetFor(key + 2u, radius); }

    // A selected field biases the walk without changing the contact rule.
    if (u.inputWeight > 0.0) {
        let level = heightAt((vec2f(cell.xy) + vec2f(0.5)) / vec2f(dims.xy));
        let weight = u.inputWeight * 0.01;
        let angle = level * 6.28318530718;
        let bias = vec2f(cos(angle), sin(angle)) * f32(radius);
        let directed = mix(vec2f(jump.xy), bias, weight);
        jump = vec3i(vec2i(floor(directed + vec2f(0.5))), jump.z);
    }
    if (u.attrition > 0.0 && f32(mixBits(key + 3u) % 10000u) < u.attrition * 100.0) {
        return vec4f(state.xyz, 8388608.0);
    }

    // Keep unwrapped displacement until publication, so crossing the seam
    // cannot impart a spurious impulse to another particle behavior.
    let counter = select(state.w + 1.0, 1.0, state.w >= 8388607.0);
    return vec4f(state.xyz + vec3f(jump), counter);
}
