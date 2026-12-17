struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
    initial: i32,
    decay: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var gridTex: texture_2d<f32>;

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

// All contact decisions read the same old grid. The newly written grid
// becomes visible only after the whole cohort has finished this draw.
fn touching(p: vec3i, dims: vec3i) -> bool {
    let radius = min(1, dims.z - 1);
    for (var z: i32 = -radius; z <= radius; z++) {
        for (var y: i32 = -1; y <= 1; y++) {
            for (var x: i32 = -1; x <= 1; x++) {
                let q = p + vec3i(x, y, z);
                let wrapped = torus(q, dims);
                let node = textureLoad(gridTex, atlas(wrapped, dims), 0);
                // Python clips the initial seed mask. Later growth wraps.
                if (node.x > 0.0 && (node.w == 0.0 || dims.z > 1 || all(q == wrapped))) { return true; }
            }
        }
    }
    return false;
}

fn firstRoot(pool: vec2i, dims: vec3i) -> i32 {
    let count = pool.x * pool.y;
    // Start in the middle of an ordered source. Random layouts retain
    // the emitter jitter. Remaining roots sample the full source.
    var root: i32 = (count + pool.x) / 2;
    if (dims.z > 1) {
        var bits: u32 = 0u;
        for (var side: u32 = u32(pool.x); side > 1u; side >>= 1u) { bits += 2u; }
        let nx = 1 << ((bits + 2u) / 3u);
        let ny = 1 << ((bits + 1u) / 3u);
        root = (count + nx * ny + nx) / 2;
    }
    return root;
}

// Invert the odd permutation on the power-of-two emitter pool. Drawing
// in rank order puts every seed before any walker at the same location.
fn rankedSlot(rank: u32, root: i32, pool: vec2i) -> vec2i {
    let index = i32((rank * 4276115653u) & u32(pool.x * pool.y - 1)) ^ root;
    return vec2i(index % pool.x, index / pool.x);
}

struct VertexOutput {
    @builtin(position) position: vec4f,
    @location(0) @interpolate(flat) owner: vec4f,
}

@vertex
fn vs_main(@builtin(vertex_index) index: u32) -> VertexOutput {
    let pool = vec2i(textureDimensions(xyzTex));
    let dims = lattice();
    let slot = rankedSlot(index, firstRoot(pool, dims), pool);
    let state = textureLoad(xyzTex, slot, 0);
    let hidden = vec4f(-2.0, -2.0, 0.0, 1.0);
    if (state.w == 0.0 || state.w >= 8388608.0 || (u.initial != 0 && state.w > 0.0)) {
        return VertexOutput(hidden, vec4f(0.0));
    }

    // The prior grid can still trigger a contact this iteration. Retire
    // expired residents before publishing the grid for the next one.
    if (u.initial == 0 && state.w < 0.0 && state.w > -65536.0 && (1.0 - state.w) * u.decay > 32.0) {
        return VertexOutput(hidden, vec4f(0.0));
    }
    let cell = torus(vec3i(state.xyz), dims);
    let pixel = atlas(cell, dims);
    var resident: vec4f = vec4f(0.0);
    if (state.w > 0.0) {
        resident = textureLoad(gridTex, pixel, 0);
        if (resident.x > 0.0) {
            if (resident.w == 0.0 || dims.z > 1) { return VertexOutput(hidden, vec4f(0.0)); }
        } else if (!touching(cell, dims)) {
            return VertexOutput(hidden, vec4f(0.0));
        }
    }

    // Non-blended points select exactly one owner in primitive order,
    // even if many walkers landed together. Keep the two integer coordinates
    // separate so every pool address is exactly representable in half floats.
    let center = (vec2f(pixel) + vec2f(0.5)) / vec2f(textureDimensions(gridTex));
    let clip = center * 2.0 - vec2f(1.0);
    let seed = select(0.0, 1.0, state.w == -65536.0);
    var owner: vec4f = vec4f(vec2f(slot + vec2i(1)), min(1024.0, 1.0 + max(0.0, -state.w)), seed);
    // A direct hit on a planar seed keeps its owner and promotes its
    // initially clipped neighborhood to the periodic growth mask.
    if (resident.x > 0.0) { owner = vec4f(resident.xyz, 0.0); }
    return VertexOutput(vec4f(clip.x, -clip.y, 0.0, 1.0), owner);
}

@fragment
fn fs_main(in: VertexOutput) -> @location(0) vec4f {
    return in.owner;
}
