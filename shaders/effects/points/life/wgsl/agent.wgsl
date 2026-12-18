// Particle Life agent pass - Common Agent Architecture middleware
// Combined force evaluation + integration in single pass
// Reads from global_xyz/vel/rgba + internal data, writes back all 4
// Normalized XY, centered depth

struct Uniforms {
    resolution: vec2f,
    time: f32,
    particleDepth: f32,
    particleAdvanced: i32,
    typeCount: i32,
    attractionScale: f32,
    repulsionScale: f32,
    minRadius: f32,
    maxRadius: f32,
    maxSpeed: f32,
    friction: f32,
    boundaryMode: i32,
    matrixSeed: f32,
    symmetricForces: i32,
    useTypeColor: i32,
    diffuseActive: f32,
}

struct Outputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
    @location(2) rgba: vec4f,
    @location(3) data: vec4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(3) var xyzTex: texture_2d<f32>;
@group(0) @binding(4) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var dataTex: texture_2d<f32>;
@group(0) @binding(7) var forceMatrix: texture_2d<f32>;
@group(0) @binding(8) var baseColorTex: texture_2d<f32>;
@group(0) @binding(9) var inputSampler: sampler;
@group(0) @binding(10) var diffuseTex: texture_2d<f32>;

// === HASH FUNCTIONS ===

fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

// Type colors (rainbow palette)
fn typeColor(typeId: i32, totalTypes: i32) -> vec3f {
    let hue = f32(typeId) / f32(totalTypes);
    let h = hue * 6.0;
    let c = 1.0;
    let x = c * (1.0 - abs(h % 2.0 - 1.0));
    var rgb: vec3f;
    if (h < 1.0) { rgb = vec3f(c, x, 0.0); }
    else if (h < 2.0) { rgb = vec3f(x, c, 0.0); }
    else if (h < 3.0) { rgb = vec3f(0.0, c, x); }
    else if (h < 4.0) { rgb = vec3f(0.0, x, c); }
    else if (h < 5.0) { rgb = vec3f(x, 0.0, c); }
    else { rgb = vec3f(c, 0.0, x); }
    return rgb;
}

// === FORCE FUNCTIONS ===

fn radialForce(dist: f32, strength: f32, prefDist: f32, curveShape: f32) -> f32 {
    let normDist = (dist - u.minRadius) / max(u.maxRadius - u.minRadius, 0.000001);

    // Scale forces to velocity space: force magnitude should be proportional to maxSpeed
    // A full-strength force should produce significant but not instant max velocity
    let forceScale = u.maxSpeed * 10.0;

    if (normDist < 0.0) {
        // Inside minRadius: hard repulsion
        return -u.repulsionScale * (1.0 - dist / u.minRadius) * forceScale;
    }

    if (normDist > 1.0) {
        // Outside maxRadius: no force
        return 0.0;
    }

    // In the interaction band: apply force curve
    var force: f32;
    if (normDist < prefDist) {
        force = strength * (normDist / prefDist);
    } else {
        force = strength * (1.0 - (normDist - prefDist) / (1.0 - prefDist));
    }

    // Apply curve shape
    let shaped = sign(force) * pow(abs(force), 1.0 - curveShape * 0.5);

    // Scale by attraction/repulsion multipliers and forceScale
    if (shaped > 0.0) {
        return shaped * u.attractionScale * forceScale;
    } else {
        return shaped * u.repulsionScale * forceScale;
    }
}

// Match the emitter's X-fast lattice. Adjacent slots on ordered layouts
// stay useful even when there are few candidates inside the search radius.
fn latticeShape(side: i32) -> vec3i {
    if (side == 64) { return vec3i(16, 16, 16); }
    if (side == 128) { return vec3i(32, 32, 16); }
    if (side == 256) { return vec3i(64, 32, 32); }
    if (side == 512) { return vec3i(64, 64, 64); }
    if (side == 1024) { return vec3i(128, 128, 64); }
    return vec3i(256, 128, 128);
}

// Sample the original lattice neighbors, nearby slots on a curve and
// reciprocal pairs from the whole pool. Rotate only part of the latter
// so moving agents meet new neighbors without losing the entire group.
fn volumeNeighbor(k: i32, id: i32, cell: vec3i, dims: vec3i, total: i32, sweep: i32) -> i32 {
    if (k < 26) {
        let n = k + (select(0, 1, k >= 13));
        let offset = vec3i(n % 3, (n / 3) % 3, n / 9) - vec3i(1);
        let nextCell = (cell + offset + dims) & (dims - vec3i(1));
        return nextCell.x + dims.x * (nextCell.y + dims.y * nextCell.z);
    }
    var delta = 2 + (k - 26) / 2;
    if (k >= 36) {
        var pairId = (k - 36) / 2;
        if (pairId >= 9) { pairId = 9 + (pairId - 9 + sweep) % 125; }
        // An odd stride permutes the power-of-two half range.
        let offset = u32(pairId) * 2654435761u + 1013904223u;
        delta = i32(offset & u32(total / 2 - 1));
    }
    if (k % 2 == 0) { delta = -delta; }
    return (id + delta + total) % total;
}

fn limitVec(v: vec3f, maxLen: f32) -> vec3f {
    let len = length(v);
    if (len > maxLen && len > 0.0) {
        return v * (maxLen / len);
    }
    return v;
}

// A newborn neighbor has no current type in the private state yet.
// Evaluate the same assignment at both ends of each interaction.
fn birthType(id: i32, epoch: u32) -> i32 {
    return min(u.typeCount - 1, i32(hash(u32(id) + epoch + 4u) * f32(u.typeCount)));
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let coord = vec2i(fragCoord.xy);
    let stateSize = vec2i(textureDimensions(xyzTex, 0));
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let data = textureLoad(dataTex, coord, 0);
    if (xyz.w < 0.5) {
        return Outputs(xyz, vel, rgba, data);
    }

    // Life's speed and friction are per fixed step. Exchange velocity
    // with neighboring behaviors in normalized units per second.
    let volume = u.particleDepth > 0.0;
    var pos = xyz.xyz;
    var velocity = vel.xyz / 60.0;
    // Upstream has already integrated this part of the motion.
    let advanced = u.particleAdvanced != 0;
    let consumed = select(vec3f(0.0), velocity, advanced);
    if (!volume) {
        pos.z = 0.0;
        velocity.z = 0.0;
    }
    let id = coord.x + coord.y * stateSize.x;
    let total = stateSize.x * stateSize.y;
    let epoch = u32(fract(u.time) * 1000.0);
    var myType = i32(data.x) % u.typeCount;
    var mass = data.y;
    let birth = xyz.w > 1.5 || mass == 0.0;
    if (birth) {
        let initSeed = u32(id) + epoch;
        myType = birthType(id, epoch);
        mass = 0.8 + hash(initSeed + 5u) * 0.4;
        if (!advanced && dot(velocity, velocity) == 0.0) {
            let angle = hash(initSeed + 2u) * 6.28318530718;
            let speed = hash(initSeed + 3u) * u.maxSpeed * 0.3;
            let z = select(0.0, vel.w * 2.0, volume);
            let r = sqrt(max(0.0, 1.0 - z * z));
            velocity = vec3f(vec2f(cos(angle), sin(angle)) * r, z) * speed;
        }
    }

    // The private half-float texture can hold exact one-based state
    // coordinates. Remember one close encounter while the sample set
    // turns over. Validate position and liveness again every step.
    let remembered = vec2i(data.zw) - vec2i(1);
    let hasNeighbor = volume && !birth && remembered.x >= 0 && remembered.y >= 0 &&
        remembered.x < stateSize.x && remembered.y < stateSize.y;
    var nearest = u.maxRadius * u.maxRadius;
    var nextNeighbor = vec2f(0.0);
    var totalForce = vec3f(0.0);
    let bounds = vec3f(1.0, 1.0, select(1.0, u.particleDepth, volume));
    let dims = latticeShape(stateSize.x);
    let cell = vec3i(id % dims.x, (id / dims.x) % dims.y, id / (dims.x * dims.y));
    let myCell = vec2i(clamp(pos.xy * 16.0, vec2f(0.0), vec2f(15.0)));
    let bucket = i32(fract(u.time) * 7.0);
    // Exchange one sampled neighbor continuously across each interval.
    // Keep the sum of weights and the accumulation order constant.
    let phase = fract(u.time * 7.0);
    let transfer = phase * phase * phase * (phase * (phase * 6.0 - 15.0) + 10.0);
    let samples = select(13, 12, volume);
    let sweep = i32(fract(u.time) * 125.0);
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            var checkCell = (myCell + vec2i(dx, dy) + vec2i(16)) % vec2i(16);
            let cellSeed = u32(checkCell.y * 16 + checkCell.x);
            for (var s = 0; s < samples; s++) {
                var weight = 1.0;
                var nextId: i32;
                if (volume) {
                    let k = ((dy + 1) * 3 + dx + 1) * 12 + s;
                    if (hasNeighbor && k == 107) {
                        nextId = remembered.y * stateSize.x + remembered.x;
                    } else {
                        nextId = volumeNeighbor(k, id, cell, dims, total, sweep);
                        if (hasNeighbor && nextId == remembered.y * stateSize.x + remembered.x) { continue; }
                    }
                } else {
                    if (s >= 6) {
                        let offset = (s + 1 - bucket) % 7;
                        if (offset == 0) { weight = 1.0 - transfer; }
                        if (offset == 6) { weight = transfer; }
                    }
                    let sampleSeed = cellSeed * 31u + u32(s);
                    nextId = i32(hash_uint(sampleSeed) % u32(total));
                }
                if (nextId == id) { continue; }
                let other = vec2i(nextId % stateSize.x, nextId / stateSize.x);
                let otherXyz = textureLoad(xyzTex, other, 0);
                if (otherXyz.w < 0.5) { continue; }

                var diff = otherXyz.xyz - pos;
                if (!volume) { diff.z = 0.0; }
                if (u.boundaryMode == 0) {
                    diff -= floor(diff / bounds + vec3f(0.5)) * bounds;
                }
                let distSq = dot(diff, diff);
                if (distSq < 0.00000001 || distSq > u.maxRadius * u.maxRadius) { continue; }
                if (volume && distSq < nearest) {
                    nearest = distSq;
                    nextNeighbor = vec2f(other + vec2i(1));
                }
                let otherData = textureLoad(dataTex, other, 0);
                var otherType = i32(otherData.x) % u.typeCount;
                if (otherXyz.w > 1.5 || otherData.y == 0.0) {
                    otherType = birthType(nextId, epoch);
                }
                let params = textureLoad(forceMatrix, vec2i(myType, otherType), 0);
                let dist = sqrt(distSq);
                let forceMag = radialForce(dist, params.x, params.y, params.z);
                totalForce += (diff / dist) * (forceMag * weight);
            }
        }
    }

    // Smooth repeated contacts in dense volumes before applying drag.
    if (volume) {
        totalForce = limitVec(totalForce * 0.05, u.maxSpeed * 0.5);
    }
    velocity += totalForce / max(mass, 0.1);
    velocity *= 1.0 - u.friction;
    velocity = limitVec(velocity, u.maxSpeed);
    pos += velocity - consumed;
    if (u.boundaryMode == 0) {
        let origin = vec3f(0.0, 0.0, bounds.z * 0.5);
        pos += vec3f(1.0, 1.0, 0.0);
        pos -= floor((pos + origin) / bounds) * bounds;
    } else {
        if (pos.x < 0.0) { pos.x = -pos.x; velocity.x = -velocity.x; }
        if (pos.x > 1.0) { pos.x = 2.0 - pos.x; velocity.x = -velocity.x; }
        if (pos.y < 0.0) { pos.y = -pos.y; velocity.y = -velocity.y; }
        if (pos.y > 1.0) { pos.y = 2.0 - pos.y; velocity.y = -velocity.y; }
        pos = vec3f(clamp(pos.xy, vec2f(0.001), vec2f(0.999)), pos.z);
        if (volume) {
            // A step can cross a very thin volume several times.
            let t = fract((pos.z / u.particleDepth + 0.5) * 0.5) * 2.0;
            if (t > 1.0) { velocity.z = -velocity.z; }
            pos.z = (0.5 - abs(t - 1.0)) * u.particleDepth;
        }
    }

    var newVel = velocity * 60.0;
    if (advanced && u.boundaryMode == 0 && all(velocity == consumed)) {
        pos = xyz.xyz;
        newVel = vel.xyz;
    }

    var color = textureLoad(baseColorTex, coord, 0);
    if (u.diffuseActive > 0.5) {
        color = textureSampleLevel(diffuseTex, inputSampler, pos.xy, 0.0);
    } else if (u.useTypeColor != 0) {
        color = vec4f(typeColor(myType, u.typeCount), 1.0);
    }
    return Outputs(vec4f(pos, xyz.w), vec4f(newVel, vel.w), color, vec4f(f32(myType), mass, nextNeighbor));
}
