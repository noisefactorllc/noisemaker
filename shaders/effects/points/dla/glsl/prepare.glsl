#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D xyzTex;
uniform sampler2D walkTex;
uniform sampler2D gridTex;
uniform float particleDepth;
uniform int cellSpacing;
uniform float anchorDensity;
uniform float walkerDensity;
uniform int frame;
uniform int particleReset;

out vec4 fragColor;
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

ivec3 cellAt(vec3 p, ivec3 dims) {
    float z = 0.0;
    if (dims.z > 1) { z = p.z / particleDepth + 0.5; }
    return clamp(ivec3(floor(vec3(p.xy, z) * vec3(dims))), ivec3(0), dims - ivec3(1));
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
    ivec2 slot = ivec2(gl_FragCoord.xy);
    ivec2 pool = ivec2(textureSize(xyzTex, 0));
    int count = pool.x * pool.y;
    ivec3 dims = lattice();
    vec4 xyz = texelFetch(xyzTex, slot, 0);
    vec3 cell = vec3(cellAt(xyz.xyz, dims));
    uint id = uint(slot.x + pool.x * slot.y);
    int root = firstRoot(pool, dims);
    int rank = int(((id ^ uint(root)) * 1664525u) & uint(count - 1));
    int seeds = min(count, max(1, int(sqrt(floor(float(dims.y) * anchorDensity)))));
    // Budget the walkers by the projected lattice area. A cubic budget
    // would pack a growing volume solid long before branches emerge.
    int area = dims.x * dims.y;
    if (dims.z > 1) { area += (dims.x + dims.y) * dims.z; }
    float population = float(area) * walkerDensity;
    int walkers = min(count - seeds, seeds * int(population / float(seeds)));
    // Negative ages mark attached slots. A root is permanent, a positive
    // counter belongs to a free walker, and zero marks unused capacity.
    if (xyz.w < 0.5) { fragColor = vec4(0.0); return; }
    int total = seeds + walkers;
    if (rank >= total) {
        // Give the renderer intermediate samples along each actual bond.
        // Equal subdivisions use spare slots and never enter the walk.
        int segment = rank / total;
        int divisions = min(9, count / total);
        if (dims.z == 1 || segment >= divisions) { fragColor = vec4(0.0); return; }
        ivec2 child = rankedSlot(uint(rank % total), root, pool);
        fragColor = vec4(vec2(child), float(segment) / float(divisions), 0.0); return;
    }
    vec4 prior = texelFetch(walkTex, slot, 0);
    bool reset = particleReset != 0;
    if (!reset && xyz.w < 1.5 && prior.w < 0.0) {
        // A moving upstream field affects walkers, never the attached tree.
        fragColor = vec4(vec3(torus(ivec3(prior.xyz), dims)) + fract(prior.xyz), prior.w); return;
    }
    // A single emitter birth must not bring retired contacts back.
    if (!reset && prior.w == 8388609.0) { fragColor = vec4(cell, 8388609.0); return; }
    if (rank < seeds) { fragColor = vec4(cell, -65536.0); return; }
    float status = prior.w;
    if (reset || xyz.w > 1.5 || status <= 0.0 || status >= 8388608.0) {
        // Attrition and decay start fresh walks, even for planar slots
        // whose emitter variation deliberately stays fixed between lives.
        status = (reset || prior.w == 0.0 ? 1.0 : 1.0 + float(uint(frame) & 0x7ffffu));
    }
    fragColor = vec4(cell, status);
}
