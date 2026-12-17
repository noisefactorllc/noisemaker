// Physarum agent update shader - Common Agent Architecture
// Reads xyz/vel/rgba from pipeline, applies sensor-based steering

struct Uniforms {
    diffuseActive: f32,
    resolution: vec2f,
    time: f32,
    moveSpeed: f32,
    turnSpeed: f32,
    sensorAngle: f32,
    sensorDistance: f32,
    inputWeight: f32,
    fieldActive: f32,
    particleDepth: f32,
    particleAdvanced: i32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var xyzTex: texture_2d<f32>;
@group(0) @binding(3) var velTex: texture_2d<f32>;
@group(0) @binding(5) var rgbaTex: texture_2d<f32>;
@group(0) @binding(11) var diffuseTex: texture_2d<f32>;
@group(0) @binding(14) var baseColorTex: texture_2d<f32>;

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

@group(0) @binding(7) var trailTex: texture_2d<f32>;
@group(0) @binding(8) var trailSampler: sampler;
@group(0) @binding(9) var inputTex: texture_2d<f32>;
@group(0) @binding(12) var heightTex: texture_2d<f32>;
@group(0) @binding(10) var inputSampler: sampler;
@group(0) @binding(13) var heightSampler: sampler;

struct Outputs {
    @location(0) outXYZ: vec4f,
    @location(1) outVel: vec4f,
    @location(2) outRGBA: vec4f,
    @location(3) baseColor: vec4f,
}

const TAU: f32 = 6.28318530718;

fn hash(seed: u32) -> f32 {
    let state = seed * 747796405u + 2891336453u;
    let word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return f32((word >> 22u) ^ word) / 4294967295.0;
}

fn luminance(color: vec3f) -> f32 {
    return dot(color, vec3f(0.2126, 0.7152, 0.0722));
}

fn fieldValue(uv: vec2f) -> f32 {
    if (u.fieldActive > 0.5) {
        return luminance(textureSampleLevel(heightTex, heightSampler, uv, 0.0).rgb);
    }
    return luminance(textureSampleLevel(inputTex, inputSampler, uv, 0.0).rgb);
}

// Sensor depth is measured in periods, with equal response across the wrap.
fn sense(pos: vec3f, weight: f32) -> f32 {
    let uv = fract(pos.xy + vec2f(1.0));
    let trail = textureSampleLevel(trailTex, trailSampler, uv, 0.0).rgb;
    var signal = trail.r;
    if (u.particleDepth > 0.0) {
        let phase = pos.z * TAU;
        signal += 0.9 * dot(trail.gb, vec2f(cos(phase), sin(phase)));
    }
    if (weight > 0.0) {
        signal += fieldValue(uv) * weight * 0.05;
    }
    return signal;
}

// Start a stationary spatial agent with a seed-stable direction on the sphere.
fn heading(motion: vec3f, seed: f32) -> vec3f {
    if (dot(motion, motion) > 1e-16) { return normalize(motion); }
    if (u.particleDepth <= 0.0) { return vec3f(1.0, 0.0, 0.0); }
    let angle = (seed + 0.5) * TAU;
    let z = hash(bitcast<u32>(seed)) * 2.0 - 1.0;
    let radius = sqrt(max(0.0, 1.0 - z * z));
    return vec3f(vec2f(cos(angle), sin(angle)) * radius, z);
}

@fragment
fn main(@builtin(position) fragCoord: vec4f) -> Outputs {
    let coord = vec2i(fragCoord.xy);
    let xyz = textureLoad(xyzTex, coord, 0);
    let vel = textureLoad(velTex, coord, 0);
    let rgba = textureLoad(rgbaTex, coord, 0);
    let base = baseColor(coord, rgba, xyz.w);
    let depth = u.particleDepth;
    let spatial = depth > 0.0;
    if (xyz.w < 0.5) {
        return Outputs(
            vec4f(xyz.xy, select(0.0, xyz.z, spatial), xyz.w),
            vec4f(vel.xy, select(0.0, vel.z, spatial), vel.w),
            rgba, keptBaseColor(base)
        );
    }

    // Map the periodic slab to a unit domain for sensing and steering.
    var pos = vec3f(xyz.xy, 0.0);
    var motion = vec3f(vel.xy / 60.0, 0.0);
    if (spatial) {
        pos.z = xyz.z / depth;
        motion.z = (vel.z / 60.0) / depth;
    }
    let forward = heading(motion, vel.w);
    var side = vec3f(-forward.y, forward.x, 0.0);
    if (dot(side, side) < 1e-8) { side = vec3f(forward.z, 0.0, -forward.x); }
    side = normalize(side);
    let weight = clamp(u.inputWeight * 0.01, 0.0, 1.0);
    let center = pos + forward * (cos(u.sensorAngle) * u.sensorDistance);
    let span = sin(u.sensorAngle) * u.sensorDistance;
    let front = sense(pos + forward * u.sensorDistance, weight);
    let left = sense(center - side * span, weight);
    let right = sense(center + side * span, weight);

    var turn = 0.0;
    var tangent = side;
    let turnLimit = u.turnSpeed * u.moveSpeed;
    if (spatial) {
        let up = cross(forward, side);
        let above = sense(center + up * span, weight);
        let below = sense(center - up * span, weight);
        let peak = max(max(left, right), max(above, below));
        if (peak > front) {
            let slope = vec2f(right - left, above - below);
            if (dot(slope, slope) > 1e-16) {
                let axis = normalize(slope);
                tangent = side * axis.x + up * axis.y;
            } else {
                // Break a symmetric fork without biasing motion to an axis.
                let azimuth = (vel.w + u.time) * TAU;
                tangent = side * cos(azimuth) + up * sin(azimuth);
            }
            let contrast = clamp((peak - front) / max(peak, 1e-6), 0.0, 1.0);
            turn = min(turnLimit, u.sensorAngle) * contrast;
        }
    } else if (front < left && front < right) {
        turn = sin((vel.w + 3.0 * u.time) * TAU) * turnLimit;
    } else if (left >= front && left > right) {
        turn = -turnLimit;
    } else if (right >= front && right > left) {
        turn = turnLimit;
    }

    var speedScale = 1.0;
    if (weight > 0.0) {
        let brightness = clamp(fieldValue(pos.xy), 0.0, 1.0);
        speedScale = mix(1.0, mix(1.8, 0.35, brightness), weight);
    }
    let direction = forward * cos(turn) + tangent * sin(turn);
    let delta = direction * (u.moveSpeed * 0.001 * speedScale);
    // Propulsion sets the final velocity. Correct any displacement already
    // applied this step in the same unit domain used for steering.
    let advance = select(delta, delta - motion, u.particleAdvanced != 0);
    let newXY = fract(pos.xy + advance.xy + vec2f(1.0));
    let newZ = (fract(pos.z + advance.z + 0.5) - 0.5) * depth;
    let velocity = vec3f(delta.xy, delta.z * depth) * 60.0;
    return Outputs(
        vec4f(newXY, newZ, xyz.w),
        vec4f(velocity, vel.w),
        select(base, selectedDiffuse(newXY), u.diffuseActive > 0.5),
        keptBaseColor(base)
    );
}
