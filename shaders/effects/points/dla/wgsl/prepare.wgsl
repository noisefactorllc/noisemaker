struct Uniforms {
    particleDepth: f32,
    cellSpacing: i32,
    anchorDensity: f32,
    walkerDensity: f32,
    frame: i32,
    particleReset: i32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(2) var walkTex: texture_2d<f32>;
@group(0) @binding(3) var gridTex: texture_2d<f32>;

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

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
    let slot = vec2i(fragCoord.xy);
    let pool = vec2i(textureDimensions(xyzTex));
    let count = pool.x * pool.y;
    let dims = lattice();
    let xyz = textureLoad(xyzTex, slot, 0);
    let cell = vec3f(cellAt(xyz.xyz, dims));
    let id = u32(slot.x + pool.x * slot.y);
    let root = firstRoot(pool, dims);
    let rank = i32(((id ^ u32(root)) * 1664525u) & u32(count - 1));
    let seeds = min(count, max(1, i32(sqrt(floor(f32(dims.y) * u.anchorDensity)))));
    // Budget the walkers by the projected lattice area. A cubic budget
    // would pack a growing volume solid long before branches emerge.
    var area: i32 = dims.x * dims.y;
    if (dims.z > 1) { area += (dims.x + dims.y) * dims.z; }
    let population = f32(area) * u.walkerDensity;
    let walkers = min(count - seeds, seeds * i32(population / f32(seeds)));
    // Negative ages mark attached slots. A root is permanent, a positive
    // counter belongs to a free walker, and zero marks unused capacity.
    if (xyz.w < 0.5) { return vec4f(0.0); }
    let total = seeds + walkers;
    if (rank >= total) {
        // Give the renderer intermediate samples along each actual bond.
        // Equal subdivisions use spare slots and never enter the walk.
        let segment = rank / total;
        let divisions = min(9, count / total);
        if (dims.z == 1 || segment >= divisions) { return vec4f(0.0); }
        let child = rankedSlot(u32(rank % total), root, pool);
        return vec4f(vec2f(child), f32(segment) / f32(divisions), 0.0);
    }
    let prior = textureLoad(walkTex, slot, 0);
    let reset = u.particleReset != 0;
    if (!reset && xyz.w < 1.5 && prior.w < 0.0) {
        // A moving upstream field affects walkers, never the attached tree.
        return vec4f(vec3f(torus(vec3i(prior.xyz), dims)) + fract(prior.xyz), prior.w);
    }
    // A single emitter birth must not bring retired contacts back.
    if (!reset && prior.w == 8388609.0) { return vec4f(cell, 8388609.0); }
    if (rank < seeds) { return vec4f(cell, -65536.0); }
    var status: f32 = prior.w;
    if (reset || xyz.w > 1.5 || status <= 0.0 || status >= 8388608.0) {
        // Attrition and decay start fresh walks, even for planar slots
        // whose emitter variation deliberately stays fixed between lives.
        status = select(1.0 + f32(u32(u.frame) & 0x7ffffu), 1.0, reset || prior.w == 0.0);
    }
    return vec4f(cell, status);
}
