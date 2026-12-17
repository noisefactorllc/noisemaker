#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D walkTex;
uniform sampler2D gridTex;
uniform sampler2D reachTex;
uniform sampler2D velTex;
uniform sampler2D inputTex;
uniform sampler2D heightTex;
uniform float particleDepth;
uniform int cellSpacing;
uniform float fieldActive;
uniform int stride;
uniform float inputWeight;
uniform float attrition;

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

bool nearCluster(ivec3 p, ivec3 dims) {
    int height = dims.y;
    if (dims.z > 1) {
        // A radius of eight spans the previous, current and following
        // packed bytes. Test only the bits in the walker's Z interval.
        int groups = dims.z / 8;
        uint bits = 0x1ffffu << uint(p.z % 8);
        for (int k = 0; k < 3; k++) {
            int group = (p.z / 8 + groups + k - 1) % groups;
            ivec2 origin = ivec2(group % 2, group / 2) * dims.xy;
            uint windowBits = (bits >> uint(8 * k)) & 255u;
            for (int dy = -8; dy <= 8; dy++) {
                ivec2 q = origin + ivec2(p.x, (p.y + dy + 8 * height) % height);
                uint row = uint(round(texelFetch(reachTex, q, 0).x * 255.0));
                if ((row & windowBits) != 0u) { return true; }
            }
        }
        return false;
    }
    for (int dy = -8; dy <= 8; dy++) {
        int y = p.y + dy;
        vec4 line = texelFetch(reachTex, ivec2(p.x, (y + height * 8) % height), 0);
        if (line.x > 0.0 || (line.y > 0.0 && y >= 0 && y < height)) { return true; }
    }
    return false;
}

uint mixBits(uint v) {
    uint a = (v ^ (v >> 16u)) * 0x7feb352du;
    uint b = (a ^ (a >> 15u)) * 0x846ca68bu;
    return b ^ (b >> 16u);
}

int offsetFor(uint key, int radius) {
    return int(mixBits(key) % uint(2 * radius + 1)) - radius;
}

float heightAt(vec2 p) {
    vec4 color;
    if (fieldActive > 0.5) {
        ivec2 size = ivec2(textureSize(heightTex, 0));
        color = texelFetch(heightTex, min(ivec2(p * vec2(size)), size - ivec2(1)), 0);
    } else {
        ivec2 size = ivec2(textureSize(inputTex, 0));
        color = texelFetch(inputTex, min(ivec2(p * vec2(size)), size - ivec2(1)), 0);
    }
    return clamp(dot(color.rgb, vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
}

// At attachment, choose a neighbor that was already present before this
// iteration. Keep the direction in exact quarter cells in the private state.
vec3 parentOffset(ivec3 cell, ivec3 dims) {
    ivec3 parent = ivec3(0);
    float best = 0.0;
    for (int z = -1; z <= 1; z++) {
        for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
                ivec3 d = ivec3(x, y, z);
                ivec3 q = torus(cell + d, dims);
                float age = texelFetch(gridTex, atlas(q, dims), 0).z;
                float priority = 4.0 - dot(vec3(d), vec3(d)) + min(0.99, age * 0.001);
                if (age > 1.0 && priority > best) {
                    best = priority;
                    parent = d;
                }
            }
        }
    }
    return (vec3(parent) + vec3(1.0)) * 0.25;
}

void main() {
    ivec2 slot = ivec2(gl_FragCoord.xy);
    vec4 state = texelFetch(walkTex, slot, 0);
    if (state.w == 0.0 || state.w >= 8388608.0) { fragColor = state; return; }
    ivec3 dims = lattice();
    ivec3 cell = torus(ivec3(state.xyz), dims);
    vec4 node = texelFetch(gridTex, atlas(cell, dims), 0);
    ivec2 owner = ivec2(node.xy) - ivec2(1);
    if (owner.x >= 0) {
        // All occurrences stop, but only one slot draws the occupied cell.
        if (!all(equal(owner, slot))) { fragColor = vec4(state.xyz, 8388609.0); return; }
        if (state.w <= -65536.0) { fragColor = vec4(state.xyz, (node.w > 0.0 ? -65536.0 : -65537.0)); return; }
        if (state.w > 0.0 && dims.z > 1) {
            fragColor = vec4(vec3(cell) + parentOffset(cell, dims), -1.0); return;
        }
        float age = min(65535.0, 1.0 + max(0.0, -state.w));
        fragColor = vec4(state.xyz, -age); return;
    }

    // An expired contact is absent from both the grid and the renderer.
    if (state.w < 0.0) { fragColor = vec4(state.xyz, 8388608.0); return; }

    // Step only after all contacts have expanded the neighborhood. A
    // separate integer draw per axis includes diagonal and stationary moves.
    int radius = (nearCluster(cell, dims) ? 1 : stride);
    ivec2 pool = ivec2(textureSize(walkTex, 0));
    uint id = uint(slot.x + slot.y * pool.x);
    uint seed = uint(clamp(texelFetch(velTex, slot, 0).w + 0.5, 0.0, 1.0) * 65535.0);
    uint key = mixBits(id ^ (seed * 0x9e3779b9u)) ^ (uint(max(1.0, state.w)) * 0x85ebca6bu);
    ivec3 jump = ivec3(offsetFor(key, radius), offsetFor(key + 1u, radius), 0);
    if (dims.z > 1) { jump.z = offsetFor(key + 2u, radius); }

    // A selected field biases the walk without changing the contact rule.
    if (inputWeight > 0.0) {
        float level = heightAt((vec2(cell.xy) + vec2(0.5)) / vec2(dims.xy));
        float weight = inputWeight * 0.01;
        float angle = level * 6.28318530718;
        vec2 bias = vec2(cos(angle), sin(angle)) * float(radius);
        vec2 directed = mix(vec2(jump.xy), bias, weight);
        jump = ivec3(ivec2(floor(directed + vec2(0.5))), jump.z);
    }
    if (attrition > 0.0 && float(mixBits(key + 3u) % 10000u) < attrition * 100.0) {
        fragColor = vec4(state.xyz, 8388608.0); return;
    }

    // Keep unwrapped displacement until publication, so crossing the seam
    // cannot impart a spurious impulse to another particle behavior.
    float counter = (state.w >= 8388607.0 ? 1.0 : state.w + 1.0);
    fragColor = vec4(state.xyz + vec3(jump), counter);
}
