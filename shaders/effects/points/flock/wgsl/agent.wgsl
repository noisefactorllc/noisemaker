// Flock agent pass - Common Agent Architecture middleware
// Reads from global_xyz/vel/rgba, applies boids flocking, writes back
// State format: xyz=[x, y, z, alive] vel=[vx, vy, vz, seed] rgba=[r, g, b, a]
// Normalized XY, centered depth

struct Uniforms {
    diffuseActive: f32,
    resolution: vec2f,
    time: f32,
    particleDepth: f32,
    particleAdvanced: i32,
    separation: f32,
    alignment: f32,
    cohesion: f32,
    perceptionRadius: f32,
    separationRadius: f32,
    maxSpeed: f32,
    maxForce: f32,
    boundaryMode: i32,
    wallMargin: f32,
    noiseWeight: f32,
}

struct Outputs {
    @location(0) xyz: vec4f,
    @location(1) vel: vec4f,
    @location(2) rgba: vec4f,
    @location(3) baseColor: vec4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(3) var xyzTex: texture_2d<f32>;
@group(0) @binding(4) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(6) var diffuseTex: texture_2d<f32>;
@group(0) @binding(7) var baseColorTex: texture_2d<f32>;

fn selectedDiffuse(uv: vec2f) -> vec4f {
    let size = textureDimensions(diffuseTex, 0);
    let pixel = clamp(vec2i(clamp(uv, vec2f(0.0), vec2f(0.999999)) * vec2f(size)), vec2i(0), vec2i(size) - vec2i(1));
    return textureLoad(diffuseTex, pixel, 0);
}

// The agent's color without a diffuse map. baseColorTex keeps it (alpha > 0)
// while a diffuse map is active and is cleared otherwise. pointsEmit marks a
// freshly spawned agent with xyz.w > 1.5 so respawns take the new birth color
// without comparing rgba against inputTex.
fn baseColor(coord: vec2i, rgba: vec4f, alive: f32) -> vec4f {
    if (alive > 1.5) { return rgba; }
    let kept = textureLoad(baseColorTex, coord, 0);
    return select(kept, rgba, kept.a == 0.0);
}

fn keptBaseColor(base: vec4f) -> vec4f {
    return select(vec4f(0.0), vec4f(base.rgb, max(base.a, 1.0 / 255.0)), u.diffuseActive > 0.5);
}

fn hash_uint(seed: u32) -> u32 {
    var state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

fn hash(seed: u32) -> f32 {
    return f32(hash_uint(seed)) / 4294967295.0;
}

fn hashBits(bits: u32) -> f32 {
    return f32(hash_uint(bits)) / 4294967295.0;
}

fn noise2D(p: vec2f) -> f32 {
    let i = floor(p);
    let f = fract(p);
    let ff = f * f * (3.0 - 2.0 * f);
    let n = i.x + i.y * 57.0;
    return mix(
        mix(hashBits(bitcast<u32>(n)), hashBits(bitcast<u32>(n + 1.0)), ff.x),
        mix(hashBits(bitcast<u32>(n + 57.0)), hashBits(bitcast<u32>(n + 58.0)), ff.x),
        ff.y
    ) * 2.0 - 1.0;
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

fn steerTowards(direction: vec3f, velocity: vec3f) -> vec3f {
    let len = length(direction);
    if (len == 0.0) { return vec3f(0.0); }
    return limitVec(direction * (u.maxSpeed / len) - velocity, u.maxForce);
}

// Each component varies only along the other two axes. This gives a
// divergence-free current that closes at the volume faces and loop seam.
fn currentAt(p: vec3f) -> vec3f {
    let q = (p + vec3f(1.0, -1.0, 1.0) * fract(u.time)) * 6.28318530718;
    return (sin(q.yzx) + cos(q.zxy)) * 0.5;
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let coord = vec2i(fragCoord.xy);
    let stateSize = vec2i(textureDimensions(xyzTex, 0));
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.w);
    if (xyz.w < 0.5) {
        return Outputs(xyz, vel, rgba, keptBaseColor(base));
    }

    // Steering controls are in pixels per fixed step. The shared state
    // stores normalized displacement per second, including depth.
    let volume = u.particleDepth > 0.0;
    // A world-space sphere stays a sphere at every viewport aspect.
    let side = min(u.resolution.x, u.resolution.y);
    let units = select(vec3f(u.resolution, side), vec3f(side), volume);
    let bounds = vec3f(units.xy, select(1.0, u.particleDepth, volume) * units.z);
    var pos = xyz.xyz * units;
    var velocity = vel.xyz * units / 60.0;
    // Upstream has already integrated this part of the motion.
    let advanced = u.particleAdvanced != 0;
    let consumed = select(vec3f(0.0), velocity, advanced);
    if (!volume) {
        pos.z = 0.0;
        velocity.z = 0.0;
    }

    let id = coord.x + coord.y * stateSize.x;
    let total = stateSize.x * stateSize.y;
    var current = vec3f(0.0);
    if (volume) {
        current = currentAt(pos / bounds);
        // Start resting births along a smooth current. Never replace an
        // incoming velocity from another behavior on the birth step.
        if (!advanced && xyz.w > 1.5 && dot(velocity, velocity) == 0.0) {
            let azimuth = hash(u32(id) + 12345u) * 6.28318530718;
            let jitter = vec3f(cos(azimuth), sin(azimuth), vel.w * 2.0);
            let heading = current + 0.25 * jitter;
            let speed = u.maxSpeed * (0.5 + vel.w * 0.5);
            velocity = heading * (speed / max(length(heading), 0.0001));
        }
    }

    var separationSum = vec3f(0.0);
    var alignmentSum = vec3f(0.0);
    var cohesionSum = vec3f(0.0);
    var separationCount = 0;
    var neighborCount = 0;
    let perceptionSq = u.perceptionRadius * u.perceptionRadius;
    let separationSq = u.separationRadius * u.separationRadius;

    let dims = latticeShape(stateSize.x);
    let cell = vec3i(id % dims.x, (id / dims.x) % dims.y, id / (dims.x * dims.y));
    let myCell = vec2i(clamp(pos.xy / (units.xy / 16.0), vec2f(0.0), vec2f(15.0)));
    let bucket = i32(fract(u.time) * 10.0);
    let sweep = i32(fract(u.time) * 125.0);
    for (var dy = -1; dy <= 1; dy++) {
        for (var dx = -1; dx <= 1; dx++) {
            var checkCell = myCell + vec2i(dx, dy);
            if (u.boundaryMode == 0) {
                checkCell = (checkCell + vec2i(16)) % vec2i(16);
            } else {
                checkCell = clamp(checkCell, vec2i(0), vec2i(15));
            }
            let cellSeed = u32(checkCell.y * 16 + checkCell.x);
            for (var s = 0; s < 8; s++) {
                var nextId: i32;
                if (volume) {
                    let k = ((dy + 1) * 3 + dx + 1) * 8 + s;
                    nextId = volumeNeighbor(k, id, cell, dims, total, sweep);
                } else {
                    let sampleSeed = cellSeed * 31u + u32((s + bucket) % 10);
                    nextId = i32(hash_uint(sampleSeed) % u32(total));
                }
                if (nextId == id) { continue; }
                let other = vec2i(nextId % stateSize.x, nextId / stateSize.x);
                let otherXyz = textureLoad(xyzTex, other, 0);
                if (otherXyz.w < 0.5) { continue; }

                var diff = otherXyz.xyz * units - pos;
                if (!volume) { diff.z = 0.0; }
                if (u.boundaryMode == 0) {
                    diff -= floor(diff / bounds + vec3f(0.5)) * bounds;
                }
                let distSq = dot(diff, diff);
                if (distSq <= 0.0) { continue; }
                if (distSq < separationSq) {
                    separationSum -= diff / sqrt(distSq);
                    separationCount++;
                }
                if (distSq < perceptionSq) {
                    var otherVelocity = textureLoad(velTex, other, 0).xyz * units / 60.0;
                    if (!volume) { otherVelocity.z = 0.0; }
                    alignmentSum += otherVelocity;
                    // Shortest displacements point across the seam correctly.
                    cohesionSum += diff;
                    neighborCount++;
                }
            }
        }
    }

    var steer = vec3f(0.0);
    if (separationCount > 0) {
        steer += steerTowards(separationSum / f32(separationCount), velocity) * u.separation;
    }
    if (neighborCount > 0) {
        steer += steerTowards(alignmentSum / f32(neighborCount), velocity) * u.alignment;
        steer += steerTowards(cohesionSum / f32(neighborCount), velocity) * u.cohesion;
    }
    if (u.noiseWeight > 0.0) {
        if (!volume) {
            let angle = fract(u.time) * 6.28318530718;
            let offset = vec2f(cos(angle) - 1.0, sin(angle)) * 0.5;
            let nx = noise2D(pos.xy * 0.01 + offset);
            let ny = noise2D(pos.xy * 0.01 + vec2f(100.0) + offset);
            current = vec3f(nx, ny, 0.0);
        }
        steer += current * u.maxForce * u.noiseWeight;
    }

    // Center Z for the simulations and use positive coordinates for walls.
    let origin = vec3f(0.0, 0.0, bounds.z * 0.5);
    pos += origin;
    if (u.boundaryMode == 1) {
        let margin = min(vec3f(u.wallMargin), bounds * 0.5);
        let low = max(vec3f(0.0), vec3f(1.0) - pos / margin);
        let high = max(vec3f(0.0), vec3f(1.0) - (bounds - pos) / margin);
        steer += (low - high) * (u.maxForce * 2.0);
    }
    velocity = limitVec(velocity + steer, u.maxSpeed);
    pos += velocity - consumed;
    if (u.boundaryMode == 0) {
        pos += bounds;
        pos -= bounds * floor(pos / bounds);
    } else {
        let inset = min(vec3f(1.0, 1.0, 0.0), bounds * 0.5);
        pos = clamp(pos, inset, bounds - inset);
    }
    var newPos = (pos - origin) / units;
    var newVel = velocity * 60.0 / units;
    // Avoid a lossy units and wrap round trip on untouched slots.
    if (advanced && u.boundaryMode == 0 && all(velocity == consumed)) {
        newPos = xyz.xyz;
        newVel = vel.xyz;
    } else if (!volume) {
        newPos.z = 0.0;
        newVel.z = 0.0;
    }
    return Outputs(vec4f(newPos, xyz.w), vec4f(newVel, vel.w), select(base, selectedDiffuse(newPos.xy), u.diffuseActive > 0.5), keptBaseColor(base));
}
