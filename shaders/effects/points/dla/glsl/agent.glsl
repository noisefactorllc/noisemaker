#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;

// Standard uniforms
uniform vec2 resolution;
uniform int frame;

// DLA parameters
uniform float stride;
uniform float inputWeight;
uniform float fieldActive;
uniform float attrition;
uniform int stateSize;
uniform bool resetState;

// Input state from pipeline (from pointsEmit)
uniform sampler2D xyzTex;    // [x, y, z, alive]
uniform sampler2D velTex;    // [vx, vy, vz, seed]
uniform sampler2D rgbaTex;   // [r, g, b, a]

// DLA internal textures
uniform sampler2D gridTex;   // Anchor grid (internal, not rendered)
uniform sampler2D heightTex;
uniform sampler2D inputTex;  // For input-weighted movement

// Output state (MRT)
layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;

uniform sampler2D diffuseTex;
uniform float diffuseActive;

vec4 selectedDiffuse(vec2 uv) {
    ivec2 size = textureSize(diffuseTex, 0);
    ivec2 pixel = clamp(ivec2(clamp(uv, vec2(0.0), vec2(0.999999)) * vec2(size)), ivec2(0), size - 1);
    return texelFetch(diffuseTex, pixel, 0);
}

uniform sampler2D baseColorTex;  // Agent color kept while a diffuse map is active
layout(location = 3) out vec4 outBaseColor;

// This private texture keeps a byte-exact RGBA pair in each of RG,
// a walk seed or negative attachment flag in B and a contact pulse in A.
// Nonpositive R means no saved tint. Transparent black is valid data.
vec4 saveWalk(vec4 base, float seed, bool contact) {
    vec4 bytes = floor(base * 255.0 + 0.5);
    vec2 packedTint = bytes.rb * 256.0 + bytes.ga;
    return vec4(diffuseActive > 0.5 ? packedTint + vec2(1.0) : vec2(0.0), seed, contact ? 1.0 : 0.0);
}

vec4 savedColor(vec4 state) {
    vec2 high = floor((state.rg - vec2(1.0)) / 256.0);
    vec2 low = state.rg - vec2(1.0) - high * 256.0;
    return vec4(high.x, low.x, high.y, low.y) / 255.0;
}

// Integer-based hash for deterministic randomness
uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint seed) {
    return float(hash_uint(seed)) / 4294967295.0;
}

// Each draw starts from the binary32 bits of the previous unit sample.
// Normalize the mantissa in integers, including the exact zero case.
uint unitBits(uint bits) {
    uint mantissa = bits & 0x007fffffu;
    if (mantissa == 0u) {
        return 0u;
    }
    uint exponent = 127u;
    while (mantissa < 0x00800000u) {
        mantissa <<= 1u;
        exponent -= 1u;
    }
    return (exponent << 23u) | (mantissa & 0x007fffffu);
}

uint randBits(uint bits) {
    uint inner = hash_uint(unitBits(bits));
    return hash_uint(inner + 1u);
}

float toUnit(uint bits) {
    return uintBitsToFloat((bits & 0x007FFFFFu) | 0x3F800000u) - 1.0;
}

vec2 directionFor(uint bits) {
    float theta = toUnit(bits) * 6.28318530718;
    return vec2(cos(theta), sin(theta));
}

vec2 wrap01(vec2 v) {
    // A tiny negative value can round up to one after fract.
    return min(fract(v), vec2(0.99999994));
}

float sampleGrid(vec2 uv) {
    ivec2 dims = textureSize(gridTex, 0);
    ivec2 coord = min(ivec2(wrap01(uv) * vec2(dims)), dims - 1);
    return texelFetch(gridTex, coord, 0).a;
}

float neighborhood(vec2 uv, float radius) {
    vec2 gridDims = vec2(textureSize(gridTex, 0));
    vec2 texel = radius / gridDims;
    float accum = 0.0;
    accum += sampleGrid(uv);
    accum += sampleGrid(uv + vec2(texel.x, 0.0));
    accum += sampleGrid(uv - vec2(texel.x, 0.0));
    accum += sampleGrid(uv + vec2(0.0, texel.y));
    accum += sampleGrid(uv - vec2(0.0, texel.y));
    return accum * 0.2;
}

// Index the same private accumulation image as a stack of Z slices.
// Address voxel centers so odd dimensions do not mix adjacent slices.
float voxel(vec3 pos) {
    vec2 size = max(floor(vec2(textureSize(gridTex, 0)) * 0.25), vec2(1.0));
    float layer = min(floor(fract(pos.z / particleDepth + 0.5) * 16.0), 15.0);
    vec2 tile = vec2(layer - 4.0 * floor(layer * 0.25), floor(layer * 0.25));
    ivec2 coord = ivec2(tile * size + min(floor(fract(pos.xy) * size), size - 1.0));
    return texelFetch(gridTex, coord, 0).a;
}

float adjacent(vec3 p, vec2 pitch) {
    vec3 x = vec3(pitch.x, 0.0, 0.0);
    vec3 y = vec3(0.0, pitch.y, 0.0);
    vec3 z = vec3(0.0, 0.0, particleDepth / 16.0);
    return max(max(voxel(p + x), voxel(p - x)),
        max(max(voxel(p + y), voxel(p - y)), max(voxel(p + z), voxel(p - z))));
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 stateDims = textureSize(xyzTex, 0);
    
    // Read input state from pipeline (from pointsEmit)
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 state = texelFetch(baseColorTex, coord, 0);
    vec4 base = xyz.w > 1.5 || state.r <= 0.0 ? rgba : savedColor(state);
    
    // Extract state
    vec2 pos = xyz.xy;
    float alive = xyz.w;
    
    // Resume the same unsigned sequence after a step, irrespective of
    // upstream momentum. Recycled slots start a fresh walk.
    uint agentId = uint(coord.x + coord.y * stateDims.x);
    float seed = alive > 1.5 || state.b <= 0.0 ? hash(agentId) + 0.001 : state.b;
    uint seedBits = hash_uint(agentId * 31u + floatBitsToUint(seed));
    if (alive < 0.5) {
        outXYZ = vec4(xyz.xyz, 0.0);
        outVel = vel;
        outRGBA = rgba;
        outBaseColor = saveWalk(base, 0.0, false);
        return;
    }

    // Grid dimensions for step size
    vec2 gridDims = vec2(textureSize(gridTex, 0));
    bool spatial = particleDepth > 0.0 && min(gridDims.x, gridDims.y) >= 4.0;
    // A contact stays in the point stream while its voxel is occupied.
    // Its deposit pulse lasts one tick, so the field can still decay.
    if (spatial && alive < 1.5 && state.b < 0.0) {
        bool held = voxel(xyz.xyz) > 0.05;
        outXYZ = vec4(xyz.xyz, held ? alive : 0.0);
        outVel = vec4(0.0, 0.0, 0.0, vel.w);
        outRGBA = diffuseActive > 0.5 ? selectedDiffuse(pos) : base;
        outBaseColor = saveWalk(base, -1.0, false);
        return;
    }
    vec2 cell = 1.0 / max(floor(gridDims * 0.25), vec2(1.0));
    float texel = (spatial ? 4.0 : 1.0) / max(gridDims.x, gridDims.y);
    float local = spatial ? adjacent(xyz.xyz, cell) : neighborhood(pos, 2.0);
    float proximity = smoothstep(0.015, 0.12, local);
    
    // Random direction for walk (each draw advances the seed state)
    seedBits = randBits(seedBits);
    vec2 randomDir = directionFor(seedBits);
    
    // Input-weighted direction
    float inputW = inputWeight / 100.0;
    float lift = 0.0;
    vec2 stepDir = randomDir;
    if (inputW > 0.0) {
        ivec2 inputDims = fieldActive > 0.5 ? textureSize(heightTex, 0) : textureSize(inputTex, 0);
        ivec2 inputCoord = min(ivec2(wrap01(pos) * vec2(inputDims)), inputDims - 1);
        vec4 inputVal = fieldActive > 0.5 ? texelFetch(heightTex, inputCoord, 0) : texelFetch(inputTex, inputCoord, 0);
        vec2 inputDir = inputVal.xy * 2.0 - 1.0;
        if (spatial) {
            // The height field supplies a scalar elevation in a volume.
            float level = dot(inputVal.rgb, vec3(0.2126, 0.7152, 0.0722));
            lift = clamp(2.0 * (level - 0.5 - xyz.z / particleDepth), -1.0, 1.0);
            float angle = level * 6.28318530718;
            inputDir = vec2(cos(angle), sin(angle));
        }
        if (length(inputDir) > 0.01) {
            inputDir = normalize(inputDir);
            vec2 biased = mix(randomDir, inputDir, inputW);
            if (length(biased) > 0.00001) { stepDir = normalize(biased); }
        }
    }
    
    // Step size: slow down near structure for finer aggregation
    float stepSize = (stride / 10.0) * texel * mix(3.0, 0.5, proximity);
    
    // Add wander jitter
    seedBits = randBits(seedBits);
    stepDir += directionFor(seedBits) * 0.3;
    stepDir = normalize(stepDir);
    
    float elevation = 0.0;
    if (particleDepth > 0.0) { elevation = mix(toUnit(hash_uint(seedBits ^ 0x63d83595u)) * 2.0 - 1.0, lift, inputW); }
    vec3 delta = vec3(stepDir * sqrt(max(0.0, 1.0 - elevation * elevation)), elevation) * stepSize;
    vec2 candidate = wrap01(pos + delta.xy);
    float z = 0.0;
    if (particleDepth > 0.0) {
        z = (min(fract((xyz.z + delta.z) / particleDepth + 0.5), 0.99999994) - 0.5) * particleDepth;
    }

    bool stuck;
    if (spatial) {
        vec3 next = vec3(candidate, z);
        stuck = voxel(next) < 0.5 && adjacent(next, cell) > 0.3;
    } else {
        stuck = sampleGrid(candidate) < 0.5 && neighborhood(candidate, 1.0) > 0.3;
    }
    
    // Attrition: random respawn (0-10 scale → 0-0.1)
    bool needsRespawn = false;
    if (attrition > 0.0) {
        float attritionRate = attrition * 0.01;
        seedBits = randBits(seedBits);
        if (toUnit(seedBits) < attritionRate) {
            needsRespawn = true;
        }
    }
    
    bool attached = stuck && spatial;
    float status = !attached && (stuck || needsRespawn) ? 0.0 : alive;
    vec3 motion = attached ? vec3(0.0) : delta * 60.0;
    float nextSeed = attached ? -1.0 : toUnit(seedBits);
    outXYZ = vec4(candidate, z, status);
    outVel = vec4(motion, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(candidate) : base;
    outBaseColor = saveWalk(base, nextSeed, stuck);
}
