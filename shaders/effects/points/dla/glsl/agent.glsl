#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D xyzTex;
uniform sampler2D velTex;
uniform sampler2D rgbaTex;
uniform sampler2D gridTex;
uniform sampler2D inputTex;
uniform sampler2D heightTex;
uniform sampler2D diffuseTex;
uniform sampler2D baseColorTex;
uniform sampler2D walkTex;
uniform float particleDepth;
uniform int cellSpacing;
uniform float fieldActive;
uniform float diffuseActive;
uniform float deposit;
uniform int particleReset;

layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;
layout(location = 3) out vec4 outBaseColor;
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

// Jitter only within the cell. A settled grain stays put as the camera
// moves, and quantizing its position always recovers the same lattice site.
vec3 grain(ivec3 cell) {
    uint v = (uint(cell.x) * 0x8da6b343u) ^ (uint(cell.y) * 0xd8163841u) ^ (uint(cell.z) * 0xcb1ab31fu);
    v = (v ^ (v >> 16u)) * 0x7feb352du;
    v = (v ^ (v >> 15u)) * 0x846ca68bu;
    v ^= v >> 16u;
    return vec3(float(v & 255u), float((v >> 8u) & 255u), float((v >> 16u) & 255u)) / 255.0;
}

// Nearby crystals screen one another from a broad overhead light.
float exposure(ivec3 cell, ivec3 dims) {
    float nearby = 0.0;
    float shade = 0.0;
    for (int z = -1; z <= 1; z++) {
        for (int y = -1; y <= 1; y++) {
            for (int x = -1; x <= 1; x++) {
                ivec3 q = torus(cell + ivec3(x, y, z), dims);
                if (texelFetch(gridTex, atlas(q, dims), 0).x > 0.0) {
                    nearby += 1.0;
                    shade += max(0.0, float(2 * y + z - x));
                }
            }
        }
    }
    return clamp(1.32 - 0.082 * nearby - 0.065 * shade, 0.23, 1.0);
}

void main() {
    ivec2 slot = ivec2(gl_FragCoord.xy);
    vec4 xyz = texelFetch(xyzTex, slot, 0);
    vec4 vel = texelFetch(velTex, slot, 0);
    vec4 state = texelFetch(walkTex, slot, 0);
    float along = (state.w == 0.0 ? state.z : 0.0);
    if (along > 0.0) {
        state = texelFetch(walkTex, ivec2(state.xy), 0);
        if (state.w >= 0.0 || state.w <= -65536.0) { state = vec4(0.0); }
    }
    ivec3 dims = lattice();
    ivec3 cell = torus(ivec3(state.xyz), dims);
    vec3 offset = vec3(0.5);
    if (dims.z > 1 && state.w < 0.0) { offset = mix(offset, grain(cell), 0.74); }
    vec3 p = (vec3(cell) + offset) / vec3(dims);
    if (along > 0.0 && state.w < 0.0) {
        ivec3 delta = ivec3(fract(state.xyz) * 4.0) - ivec3(1);
        ivec3 parent = torus(cell + delta, dims);
        vec4 node = texelFetch(gridTex, atlas(parent, dims), 0);
        if (node.x == 0.0 || all(equal(parent, cell)) || node.z < min(-state.w, 1024.0)) {
            state = vec4(0.0);
        } else {
            vec3 end = vec3(cell + delta) + mix(vec3(0.5), grain(parent), 0.74);
            p = fract(mix(p, end / vec3(dims), along));
        }
    }
    float z = (p.z - 0.5) * particleDepth;
    ivec3 start = cellAt(xyz.xyz, dims);
    vec3 travel = (state.xyz - vec3(start)) * vec3(1.0, 1.0, particleDepth) / vec3(dims);
    bool respawn = state.w >= 8388608.0 || state.w == 0.0;
    vec4 nextXYZ = (respawn ? vec4(0.0) : vec4(p.xy, z, xyz.w));
    bool moving = state.w > 0.0 && !respawn;
    vec4 nextVel = vec4((moving ? travel * 60.0 : vec3(0.0)), vel.w);

    // The full birth color remains independent of diffuse overrides,
    // opacity and contact age. Never feed presentation back into the walk.
    vec4 base = texelFetch(baseColorTex, slot, 0);
    if (particleReset != 0 || xyz.w > 1.5 || base.a == 0.0) { base = texelFetch(rgbaTex, slot, 0); }
    vec4 color = base;
    if (diffuseActive > 0.5) {
        ivec2 size = ivec2(textureSize(diffuseTex, 0));
        color = texelFetch(diffuseTex, min(ivec2(p.xy * vec2(size)), size - ivec2(1)), 0);
    }

    // Approximate Python's reverse insertion rank by contact age. Roots
    // mature first. A free walker stays faint against a grown branch.
    float age = max(0.0, -state.w);
    float maturity = age / (age + 23.0);
    float energy = min(1.0, deposit * (0.012 + 0.046 * maturity));
    float intensity = (state.w < 0.0 ? energy : 0.018);
    color *= (respawn || xyz.w < 0.5 ? 0.0 : intensity);
    if (along > 0.0) {
        color *= 0.48;
    } else if (dims.z > 1 && state.w < 0.0) {
        float light = exposure(cell, dims);
        color = vec4(color.rgb * light, color.a);
    }
    outXYZ = nextXYZ;
    outVel = nextVel;
    outRGBA = color;
    outBaseColor = base;
}
