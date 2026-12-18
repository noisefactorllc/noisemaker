#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D xyzTex;
uniform sampler2D gridTex;
uniform float particleDepth;
uniform int cellSpacing;
uniform int initial;
uniform float decay;

flat out vec4 vOwner;
// Preserve the canvas aspect and the cell budget as the source gains depth.
// Pack more Z layers at production sizes to avoid stretching the branches.
ivec3 lattice() {
    ivec2 canvas = ivec2(textureSize(gridTex, 0));
    if (particleDepth > 0.0 && min(canvas.x, canvas.y) >= 4) {
        if (min(canvas.x, canvas.y) >= 256) {
            return ivec3(max(canvas / (4 * cellSpacing), ivec2(1)), 64);
        }
        return ivec3(max(canvas / (2 * cellSpacing), ivec2(1)), 16);
    }
    return ivec3(max(canvas / cellSpacing, ivec2(1)), 1);
}

// Remainder on a negative signed operand is not portable in GLSL ES.
ivec3 torus(ivec3 p, ivec3 dims) {
    return (p + 256 * dims) % dims;
}

ivec2 atlas(ivec3 p, ivec3 dims) {
    int columns = (dims.z == 64 ? 8 : 4);
    return p.xy + ivec2(p.z % columns, p.z / columns) * dims.xy;
}

// All contact decisions read the same old grid. The newly written grid
// becomes visible only after the whole cohort has finished this draw.
bool touching(ivec3 p, ivec3 dims) {
    int radius = min(1, dims.z - 1);
    for (int z = -radius; z <= radius; z++) {
        for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
                ivec3 q = p + ivec3(x, y, z);
                ivec3 wrapped = torus(q, dims);
                vec4 node = texelFetch(gridTex, atlas(wrapped, dims), 0);
                // Python clips the initial seed mask. Later growth wraps.
                if (node.x > 0.0 && (node.w == 0.0 || dims.z > 1 || all(equal(q, wrapped)))) { return true; }
            }
        }
    }
    return false;
}

int firstRoot(ivec2 pool, ivec3 dims) {
    int count = pool.x * pool.y;
    // Start in the middle of an ordered source. Random layouts retain
    // the emitter jitter. Remaining roots sample the full source.
    int root = (count + pool.x) / 2;
    if (dims.z > 1) {
        uint bits = 0u;
        for (uint side = uint(pool.x); side > 1u; side >>= 1u) { bits += 2u; }
        int nx = 1 << ((bits + 2u) / 3u);
        int ny = 1 << ((bits + 1u) / 3u);
        root = (count + nx * ny + nx) / 2;
    }
    return root;
}

// Invert the odd permutation on the power-of-two emitter pool. Drawing
// in rank order puts every seed before any walker at the same location.
ivec2 rankedSlot(uint rank, int root, ivec2 pool) {
    int index = int((rank * 4276115653u) & uint(pool.x * pool.y - 1)) ^ root;
    return ivec2(index % pool.x, index / pool.x);
}

void main() {
    uint index = uint(gl_VertexID);
    gl_PointSize = 1.0;
    ivec2 pool = ivec2(textureSize(xyzTex, 0));
    ivec3 dims = lattice();
    ivec2 slot = rankedSlot(index, firstRoot(pool, dims), pool);
    vec4 state = texelFetch(xyzTex, slot, 0);
    vec4 hidden = vec4(-2.0, -2.0, 0.0, 1.0);
    if (state.w == 0.0 || state.w >= 8388608.0 || (initial != 0 && state.w > 0.0)) {
        gl_Position = hidden; vOwner = vec4(0.0); return;
    }

    // The prior grid can still trigger a contact this iteration. Retire
    // expired residents before publishing the grid for the next one.
    if (initial == 0 && state.w < 0.0 && state.w > -65536.0 && (1.0 - state.w) * decay > 32.0) {
        gl_Position = hidden; vOwner = vec4(0.0); return;
    }
    ivec3 cell = torus(ivec3(state.xyz), dims);
    ivec2 pixel = atlas(cell, dims);
    vec4 resident = vec4(0.0);
    if (state.w > 0.0) {
        resident = texelFetch(gridTex, pixel, 0);
        if (resident.x > 0.0) {
            if (resident.w == 0.0 || dims.z > 1) { gl_Position = hidden; vOwner = vec4(0.0); return; }
        } else if (!touching(cell, dims)) {
            gl_Position = hidden; vOwner = vec4(0.0); return;
        }
    }

    // Non-blended points select exactly one owner in primitive order,
    // even if many walkers landed together. Keep the two integer coordinates
    // separate so every pool address is exactly representable in half floats.
    vec2 center = (vec2(pixel) + vec2(0.5)) / vec2(textureSize(gridTex, 0));
    vec2 clip = center * 2.0 - vec2(1.0);
    float seed = (state.w == -65536.0 ? 1.0 : 0.0);
    vec4 owner = vec4(vec2(slot + ivec2(1)), min(1024.0, 1.0 + max(0.0, -state.w)), seed);
    // A direct hit on a planar seed keeps its owner and promotes its
    // initially clipped neighborhood to the periodic growth mask.
    if (resident.x > 0.0) { owner = vec4(resident.xyz, 0.0); }
    gl_Position = vec4(clip, 0.0, 1.0);
    vOwner = owner;
}
