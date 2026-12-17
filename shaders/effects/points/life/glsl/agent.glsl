#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

// Particle Life agent pass - Common Agent Architecture middleware
// Combined force evaluation + integration in single pass
// Reads from global_xyz/vel/rgba + internal data, writes back all 4
// Normalized XY, centered depth

// Standard uniforms
uniform vec2 resolution;
uniform float time;
uniform float particleDepth;
uniform int particleAdvanced;

// Particle Life parameters
uniform int typeCount;
uniform float attractionScale;
uniform float repulsionScale;
uniform float minRadius;
uniform float maxRadius;
uniform float maxSpeed;
uniform float friction;
uniform int boundaryMode;
uniform float matrixSeed;
uniform bool symmetricForces;
uniform bool useTypeColor;
uniform float diffuseActive;

// Input state from pipeline (from pointsEmit)
uniform sampler2D xyzTex;      // [x, y, z, alive] - normalized coords
uniform sampler2D velTex;      // [vx, vy, vz, seed]
uniform sampler2D rgbaTex;     // [r, g, b, a]
uniform sampler2D dataTex;     // [typeId, mass, neighborX, neighborY] - internal
uniform sampler2D forceMatrix; // [strength, prefDist, curveShape, 1]
uniform sampler2D baseColorTex; // Birth color preserved across frames
uniform sampler2D diffuseTex;

// Output state (MRT with 4 outputs)
layout(location = 0) out vec4 outXYZ;
layout(location = 1) out vec4 outVel;
layout(location = 2) out vec4 outRGBA;
layout(location = 3) out vec4 outData;

// === HASH FUNCTIONS ===

uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint seed) {
    return float(hash_uint(seed)) / 4294967295.0;
}

// Type colors (rainbow palette)
vec3 typeColor(int typeId, int totalTypes) {
    float hue = float(typeId) / float(totalTypes);
    float h = hue * 6.0;
    float c = 1.0;
    float x = c * (1.0 - abs(mod(h, 2.0) - 1.0));
    vec3 rgb;
    if (h < 1.0) rgb = vec3(c, x, 0.0);
    else if (h < 2.0) rgb = vec3(x, c, 0.0);
    else if (h < 3.0) rgb = vec3(0.0, c, x);
    else if (h < 4.0) rgb = vec3(0.0, x, c);
    else if (h < 5.0) rgb = vec3(x, 0.0, c);
    else rgb = vec3(c, 0.0, x);
    return rgb;
}

// === FORCE FUNCTIONS ===

float radialForce(float dist, float strength, float prefDist, float curveShape) {
    float normDist = (dist - minRadius) / max(maxRadius - minRadius, 0.000001);

    // Scale forces to velocity space: force magnitude should be proportional to maxSpeed
    // A full-strength force should produce significant but not instant max velocity
    float forceScale = maxSpeed * 10.0;

    if (normDist < 0.0) {
        // Inside minRadius: hard repulsion
        return -repulsionScale * (1.0 - dist / minRadius) * forceScale;
    }

    if (normDist > 1.0) {
        // Outside maxRadius: no force
        return 0.0;
    }

    // In the interaction band: apply force curve
    float force;
    if (normDist < prefDist) {
        force = strength * (normDist / prefDist);
    } else {
        force = strength * (1.0 - (normDist - prefDist) / (1.0 - prefDist));
    }

    // Apply curve shape
    float shaped = sign(force) * pow(abs(force), 1.0 - curveShape * 0.5);

    // Scale by attraction/repulsion multipliers and forceScale
    if (shaped > 0.0) {
        return shaped * attractionScale * forceScale;
    } else {
        return shaped * repulsionScale * forceScale;
    }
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

// A newborn neighbor has no current type in the private state yet.
// Evaluate the same assignment at both ends of each interaction.
int birthType(int id, uint epoch) {
    return min(typeCount - 1, int(hash(uint(id) + epoch + 4u) * float(typeCount)));
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 stateSize = textureSize(xyzTex, 0);
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 data = texelFetch(dataTex, coord, 0);
    if (xyz.w < 0.5) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = rgba;
        outData = data;
        return;
    }

    // Life's speed and friction are per fixed step. Exchange velocity
    // with neighboring behaviors in normalized units per second.
    bool volume = particleDepth > 0.0;
    vec3 pos = xyz.xyz;
    vec3 velocity = vel.xyz / 60.0;
    // Upstream has already integrated this part of the motion.
    bool advanced = particleAdvanced != 0;
    vec3 consumed = advanced ? velocity : vec3(0.0);
    if (!volume) {
        pos.z = 0.0;
        velocity.z = 0.0;
    }
    int id = coord.x + coord.y * stateSize.x;
    int total = stateSize.x * stateSize.y;
    uint epoch = uint(fract(time) * 1000.0);
    int myType = int(data.x) % typeCount;
    float mass = data.y;
    bool birth = xyz.w > 1.5 || mass == 0.0;
    if (birth) {
        uint initSeed = uint(id) + epoch;
        myType = birthType(id, epoch);
        mass = 0.8 + hash(initSeed + 5u) * 0.4;
        if (!advanced && dot(velocity, velocity) == 0.0) {
            float angle = hash(initSeed + 2u) * 6.28318530718;
            float speed = hash(initSeed + 3u) * maxSpeed * 0.3;
            float z = volume ? vel.w * 2.0 : 0.0;
            float r = sqrt(max(0.0, 1.0 - z * z));
            velocity = vec3(vec2(cos(angle), sin(angle)) * r, z) * speed;
        }
    }

    // The private half-float texture can hold exact one-based state
    // coordinates. Remember one close encounter while the sample set
    // turns over. Validate position and liveness again every step.
    ivec2 remembered = ivec2(data.zw) - ivec2(1);
    bool hasNeighbor = volume && !birth && remembered.x >= 0 && remembered.y >= 0 &&
        remembered.x < stateSize.x && remembered.y < stateSize.y;
    float nearest = maxRadius * maxRadius;
    vec2 nextNeighbor = vec2(0.0);
    vec3 totalForce = vec3(0.0);
    vec3 bounds = vec3(1.0, 1.0, volume ? particleDepth : 1.0);
    ivec3 dims = latticeShape(stateSize.x);
    ivec3 cell = ivec3(id % dims.x, (id / dims.x) % dims.y, id / (dims.x * dims.y));
    ivec2 myCell = ivec2(clamp(pos.xy * 16.0, vec2(0.0), vec2(15.0)));
    int bucket = int(fract(time) * 7.0);
    // Exchange one sampled neighbor continuously across each interval.
    // Keep the sum of weights and the accumulation order constant.
    float phase = fract(time * 7.0);
    float transfer = phase * phase * phase * (phase * (phase * 6.0 - 15.0) + 10.0);
    int samples = volume ? 12 : 13;
    int sweep = int(fract(time) * 125.0);
    for (int dy = -1; dy <= 1; dy++) {
        for (int dx = -1; dx <= 1; dx++) {
            ivec2 checkCell = (myCell + ivec2(dx, dy) + ivec2(16)) % ivec2(16);
            uint cellSeed = uint(checkCell.y * 16 + checkCell.x);
            for (int s = 0; s < samples; s++) {
                float weight = 1.0;
                int nextId;
                if (volume) {
                    int k = ((dy + 1) * 3 + dx + 1) * 12 + s;
                    if (hasNeighbor && k == 107) {
                        nextId = remembered.y * stateSize.x + remembered.x;
                    } else {
                        nextId = volumeNeighbor(k, id, cell, dims, total, sweep);
                        if (hasNeighbor && nextId == remembered.y * stateSize.x + remembered.x) { continue; }
                    }
                } else {
                    if (s >= 6) {
                        int offset = (s + 1 - bucket) % 7;
                        if (offset == 0) { weight = 1.0 - transfer; }
                        if (offset == 6) { weight = transfer; }
                    }
                    uint sampleSeed = cellSeed * 31u + uint(s);
                    nextId = int(hash_uint(sampleSeed) % uint(total));
                }
                if (nextId == id) { continue; }
                ivec2 other = ivec2(nextId % stateSize.x, nextId / stateSize.x);
                vec4 otherXyz = texelFetch(xyzTex, other, 0);
                if (otherXyz.w < 0.5) { continue; }

                vec3 diff = otherXyz.xyz - pos;
                if (!volume) { diff.z = 0.0; }
                if (boundaryMode == 0) {
                    diff -= floor(diff / bounds + vec3(0.5)) * bounds;
                }
                float distSq = dot(diff, diff);
                if (distSq < 0.00000001 || distSq > maxRadius * maxRadius) { continue; }
                if (volume && distSq < nearest) {
                    nearest = distSq;
                    nextNeighbor = vec2(other + ivec2(1));
                }
                vec4 otherData = texelFetch(dataTex, other, 0);
                int otherType = int(otherData.x) % typeCount;
                if (otherXyz.w > 1.5 || otherData.y == 0.0) {
                    otherType = birthType(nextId, epoch);
                }
                vec4 params = texelFetch(forceMatrix, ivec2(myType, otherType), 0);
                float dist = sqrt(distSq);
                float forceMag = radialForce(dist, params.x, params.y, params.z);
                totalForce += (diff / dist) * (forceMag * weight);
            }
        }
    }

    // Smooth repeated contacts in dense volumes before applying drag.
    if (volume) {
        totalForce = limitVec(totalForce * 0.05, maxSpeed * 0.5);
    }
    velocity += totalForce / max(mass, 0.1);
    velocity *= 1.0 - friction;
    velocity = limitVec(velocity, maxSpeed);
    pos += velocity - consumed;
    if (boundaryMode == 0) {
        vec3 origin = vec3(0.0, 0.0, bounds.z * 0.5);
        pos += vec3(1.0, 1.0, 0.0);
        pos -= floor((pos + origin) / bounds) * bounds;
    } else {
        if (pos.x < 0.0) { pos.x = -pos.x; velocity.x = -velocity.x; }
        if (pos.x > 1.0) { pos.x = 2.0 - pos.x; velocity.x = -velocity.x; }
        if (pos.y < 0.0) { pos.y = -pos.y; velocity.y = -velocity.y; }
        if (pos.y > 1.0) { pos.y = 2.0 - pos.y; velocity.y = -velocity.y; }
        pos = vec3(clamp(pos.xy, vec2(0.001), vec2(0.999)), pos.z);
        if (volume) {
            // A step can cross a very thin volume several times.
            float t = fract((pos.z / particleDepth + 0.5) * 0.5) * 2.0;
            if (t > 1.0) { velocity.z = -velocity.z; }
            pos.z = (0.5 - abs(t - 1.0)) * particleDepth;
        }
    }

    vec3 newVel = velocity * 60.0;
    if (advanced && boundaryMode == 0 && all(equal(velocity, consumed))) {
        pos = xyz.xyz;
        newVel = vel.xyz;
    }

    vec4 color = texelFetch(baseColorTex, coord, 0);
    if (diffuseActive > 0.5) {
        color = texture(diffuseTex, pos.xy);
    } else if (useTypeColor) {
        color = vec4(typeColor(myType, typeCount), 1.0);
    }
    outXYZ = vec4(pos, xyz.w);
    outVel = vec4(newVel, vel.w);
    outRGBA = color;
    outData = vec4(float(myType), mass, nextNeighbor);
}
