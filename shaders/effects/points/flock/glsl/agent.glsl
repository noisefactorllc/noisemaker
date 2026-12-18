#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Standard uniforms
uniform vec2 resolution;
uniform float time;
uniform float particleDepth;
uniform int particleAdvanced;

// Boids parameters
uniform float separation;
uniform float alignment;
uniform float cohesion;
uniform float perceptionRadius;
uniform float separationRadius;
uniform float maxSpeed;
uniform float maxForce;
uniform int boundaryMode;
uniform float wallMargin;
uniform float noiseWeight;

// Input state from pipeline (from pointsEmit)
uniform sampler2D xyzTex;    // [x, y, z, alive]
uniform sampler2D velTex;    // [vx, vy, vz, seed]
uniform sampler2D rgbaTex;   // [r, g, b, a]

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

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
vec4 baseColor(ivec2 coord, vec4 rgba, float alive) {
    if (alive > 1.5) return rgba;
    vec4 kept = texelFetch(baseColorTex, coord, 0);
    return kept.a == 0.0 ? rgba : kept;
}

vec4 keptBaseColor(vec4 base) {
    return diffuseActive > 0.5 ? vec4(base.rgb, max(base.a, 1.0 / 255.0)) : vec4(0.0);
}

uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint seed) {
    return float(hash_uint(seed)) / 4294967295.0;
}

float hashBits(uint bits) {
    return float(hash_uint(bits)) / 4294967295.0;
}

float noise2D(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n = i.x + i.y * 57.0;
    return mix(
        mix(hashBits(floatBitsToUint(n)), hashBits(floatBitsToUint(n + 1.0)), f.x),
        mix(hashBits(floatBitsToUint(n + 57.0)), hashBits(floatBitsToUint(n + 58.0)), f.x),
        f.y
    ) * 2.0 - 1.0;
}

// Match the emitter's X-fast lattice. Adjacent slots on ordered layouts
// stay useful even when there are few candidates inside the search radius.
ivec3 latticeShape(int side) {
    if (side == 64) { return ivec3(16, 16, 16); }
    if (side == 128) { return ivec3(32, 32, 16); }
    if (side == 256) { return ivec3(64, 32, 32); }
    if (side == 512) { return ivec3(64, 64, 64); }
    if (side == 1024) { return ivec3(128, 128, 64); }
    return ivec3(256, 128, 128);
}

// Sample the original lattice neighbors, nearby slots on a curve and
// reciprocal pairs from the whole pool. Rotate only part of the latter
// so moving agents meet new neighbors without losing the entire group.
int volumeNeighbor(int k, int id, ivec3 cell, ivec3 dims, int total, int sweep) {
    if (k < 26) {
        int n = k + (k >= 13 ? 1 : 0);
        ivec3 offset = ivec3(n % 3, (n / 3) % 3, n / 9) - ivec3(1);
        ivec3 nextCell = (cell + offset + dims) & (dims - ivec3(1));
        return nextCell.x + dims.x * (nextCell.y + dims.y * nextCell.z);
    }
    int delta = 2 + (k - 26) / 2;
    if (k >= 36) {
        int pairId = (k - 36) / 2;
        if (pairId >= 9) { pairId = 9 + (pairId - 9 + sweep) % 125; }
        // An odd stride permutes the power-of-two half range.
        uint offset = uint(pairId) * 2654435761u + 1013904223u;
        delta = int(offset & uint(total / 2 - 1));
    }
    if (k % 2 == 0) { delta = -delta; }
    return (id + delta + total) % total;
}

vec3 limitVec(vec3 v, float maxLen) {
    float len = length(v);
    if (len > maxLen && len > 0.0) {
        return v * (maxLen / len);
    }
    return v;
}

vec3 steerTowards(vec3 direction, vec3 velocity) {
    float len = length(direction);
    if (len == 0.0) { return vec3(0.0); }
    return limitVec(direction * (maxSpeed / len) - velocity, maxForce);
}

// Each component varies only along the other two axes. This gives a
// divergence-free current that closes at the volume faces and loop seam.
vec3 currentAt(vec3 p) {
    vec3 q = (p + vec3(1.0, -1.0, 1.0) * fract(time)) * 6.28318530718;
    return (sin(q.yzx) + cos(q.zxy)) * 0.5;
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 stateSize = textureSize(xyzTex, 0);
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.w);
    if (xyz.w < 0.5) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = rgba;
        outBaseColor = keptBaseColor(base);
        return;
    }

    // Steering controls are in pixels per fixed step. The shared state
    // stores normalized displacement per second, including depth.
    bool volume = particleDepth > 0.0;
    // A world-space sphere stays a sphere at every viewport aspect.
    float side = min(resolution.x, resolution.y);
    vec3 units = volume ? vec3(side) : vec3(resolution, side);
    vec3 bounds = vec3(units.xy, (volume ? particleDepth : 1.0) * units.z);
    vec3 pos = xyz.xyz * units;
    vec3 velocity = vel.xyz * units / 60.0;
    // Upstream has already integrated this part of the motion.
    bool advanced = particleAdvanced != 0;
    vec3 consumed = advanced ? velocity : vec3(0.0);
    if (!volume) {
        pos.z = 0.0;
        velocity.z = 0.0;
    }

    int id = coord.x + coord.y * stateSize.x;
    int total = stateSize.x * stateSize.y;
    vec3 current = vec3(0.0);
    if (volume) {
        current = currentAt(pos / bounds);
        // Start resting births along a smooth current. Never replace an
        // incoming velocity from another behavior on the birth step.
        if (!advanced && xyz.w > 1.5 && dot(velocity, velocity) == 0.0) {
            float azimuth = hash(uint(id) + 12345u) * 6.28318530718;
            vec3 jitter = vec3(cos(azimuth), sin(azimuth), vel.w * 2.0);
            vec3 heading = current + 0.25 * jitter;
            float speed = maxSpeed * (0.5 + vel.w * 0.5);
            velocity = heading * (speed / max(length(heading), 0.0001));
        }
    }

    vec3 separationSum = vec3(0.0);
    vec3 alignmentSum = vec3(0.0);
    vec3 cohesionSum = vec3(0.0);
    int separationCount = 0;
    int neighborCount = 0;
    float perceptionSq = perceptionRadius * perceptionRadius;
    float separationSq = separationRadius * separationRadius;

    ivec3 dims = latticeShape(stateSize.x);
    ivec3 cell = ivec3(id % dims.x, (id / dims.x) % dims.y, id / (dims.x * dims.y));
    ivec2 myCell = ivec2(clamp(pos.xy / (units.xy / 16.0), vec2(0.0), vec2(15.0)));
    int bucket = int(fract(time) * 10.0);
    int sweep = int(fract(time) * 125.0);
    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            ivec2 checkCell = myCell + ivec2(dx, dy);
            if (boundaryMode == 0) {
                checkCell = (checkCell + ivec2(16)) % ivec2(16);
            } else {
                checkCell = clamp(checkCell, ivec2(0), ivec2(15));
            }
            uint cellSeed = uint(checkCell.y * 16 + checkCell.x);
            for (int s = 0; s < 8; s++) {
                int nextId;
                if (volume) {
                    int k = ((dy + 1) * 3 + dx + 1) * 8 + s;
                    nextId = volumeNeighbor(k, id, cell, dims, total, sweep);
                } else {
                    uint sampleSeed = cellSeed * 31u + uint((s + bucket) % 10);
                    nextId = int(hash_uint(sampleSeed) % uint(total));
                }
                if (nextId == id) { continue; }
                ivec2 other = ivec2(nextId % stateSize.x, nextId / stateSize.x);
                vec4 otherXyz = texelFetch(xyzTex, other, 0);
                if (otherXyz.w < 0.5) { continue; }

                vec3 diff = otherXyz.xyz * units - pos;
                if (!volume) { diff.z = 0.0; }
                if (boundaryMode == 0) {
                    diff -= floor(diff / bounds + vec3(0.5)) * bounds;
                }
                float distSq = dot(diff, diff);
                if (distSq <= 0.0) { continue; }
                if (distSq < separationSq) {
                    separationSum -= diff / sqrt(distSq);
                    separationCount++;
                }
                if (distSq < perceptionSq) {
                    vec3 otherVelocity = texelFetch(velTex, other, 0).xyz * units / 60.0;
                    if (!volume) { otherVelocity.z = 0.0; }
                    alignmentSum += otherVelocity;
                    // Shortest displacements point across the seam correctly.
                    cohesionSum += diff;
                    neighborCount++;
                }
            }
        }
    }

    vec3 steer = vec3(0.0);
    if (separationCount > 0) {
        steer += steerTowards(separationSum / float(separationCount), velocity) * separation;
    }
    if (neighborCount > 0) {
        steer += steerTowards(alignmentSum / float(neighborCount), velocity) * alignment;
        steer += steerTowards(cohesionSum / float(neighborCount), velocity) * cohesion;
    }
    if (noiseWeight > 0.0) {
        if (!volume) {
            float angle = fract(time) * 6.28318530718;
            vec2 offset = vec2(cos(angle) - 1.0, sin(angle)) * 0.5;
            float nx = noise2D(pos.xy * 0.01 + offset);
            float ny = noise2D(pos.xy * 0.01 + vec2(100.0) + offset);
            current = vec3(nx, ny, 0.0);
        }
        steer += current * maxForce * noiseWeight;
    }

    // Center Z for the simulations and use positive coordinates for walls.
    vec3 origin = vec3(0.0, 0.0, bounds.z * 0.5);
    pos += origin;
    if (boundaryMode == 1) {
        vec3 margin = min(vec3(wallMargin), bounds * 0.5);
        vec3 low = max(vec3(0.0), vec3(1.0) - pos / margin);
        vec3 high = max(vec3(0.0), vec3(1.0) - (bounds - pos) / margin);
        steer += (low - high) * (maxForce * 2.0);
    }
    velocity = limitVec(velocity + steer, maxSpeed);
    pos += velocity - consumed;
    if (boundaryMode == 0) {
        pos += bounds;
        pos -= bounds * floor(pos / bounds);
    } else {
        vec3 inset = min(vec3(1.0, 1.0, 0.0), bounds * 0.5);
        pos = clamp(pos, inset, bounds - inset);
    }
    vec3 newPos = (pos - origin) / units;
    vec3 newVel = velocity * 60.0 / units;
    // Avoid a lossy units and wrap round trip on untouched slots.
    if (advanced && boundaryMode == 0 && all(equal(velocity, consumed))) {
        newPos = xyz.xyz;
        newVel = vel.xyz;
    } else if (!volume) {
        newPos.z = 0.0;
        newVel.z = 0.0;
    }
    outXYZ = vec4(newPos, xyz.w);
    outVel = vec4(newVel, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(newPos.xy) : base;
    outBaseColor = keptBaseColor(base);
}
