#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

// Common Agent Architecture inputs
uniform sampler2D xyzTex;      // [x, y, z, alive]
uniform sampler2D velTex;      // [vx, vy, vz, seed]
uniform sampler2D rgbaTex;     // [r, g, b, a]
uniform sampler2D trailTex;    // Trail texture for sensor feedback
uniform sampler2D heightTex;
uniform sampler2D inputTex;    // Input texture for field attraction

uniform vec2 resolution;
uniform float time;
uniform float particleDepth;
uniform int particleAdvanced;
uniform float moveSpeed;
uniform float turnSpeed;
uniform float sensorAngle;
uniform float sensorDistance;  // Now in normalized [0,1] coords
uniform float inputWeight;
uniform float fieldActive;

// MRT outputs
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

const float TAU = 6.28318530718;

float hash(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return float((word >> 22u) ^ word) / 4294967295.0;
}

float luminance(vec3 color) {
    return dot(color, vec3(0.2126, 0.7152, 0.0722));
}

float fieldValue(vec2 uv) {
    if (fieldActive > 0.5) {
        return luminance(textureLod(heightTex, uv, 0.0).rgb);
    }
    return luminance(textureLod(inputTex, uv, 0.0).rgb);
}

// Sensor depth is measured in periods, with equal response across the wrap.
float sense(vec3 pos, float weight) {
    vec2 uv = fract(pos.xy + vec2(1.0));
    vec3 trail = textureLod(trailTex, uv, 0.0).rgb;
    float signal = trail.r;
    if (particleDepth > 0.0) {
        float phase = pos.z * TAU;
        signal += 0.9 * dot(trail.gb, vec2(cos(phase), sin(phase)));
    }
    if (weight > 0.0) {
        signal += fieldValue(uv) * weight * 0.05;
    }
    return signal;
}

// Start a stationary spatial agent with a seed-stable direction on the sphere.
vec3 heading(vec3 motion, float seed) {
    if (dot(motion, motion) > 1e-16) { return normalize(motion); }
    if (particleDepth <= 0.0) { return vec3(1.0, 0.0, 0.0); }
    float angle = (seed + 0.5) * TAU;
    float z = hash(floatBitsToUint(seed)) * 2.0 - 1.0;
    float radius = sqrt(max(0.0, 1.0 - z * z));
    return vec3(vec2(cos(angle), sin(angle)) * radius, z);
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.w);
    float depth = particleDepth;
    bool spatial = depth > 0.0;
    if (xyz.w < 0.5) {
        outXYZ = vec4(xyz.xy, spatial ? xyz.z : 0.0, xyz.w);
        outVel = vec4(vel.xy, spatial ? vel.z : 0.0, vel.w);
        outRGBA = rgba;
        outBaseColor = keptBaseColor(base);
        return;
    }

    // Map the periodic slab to a unit domain for sensing and steering.
    vec3 pos = vec3(xyz.xy, 0.0);
    vec3 motion = vec3(vel.xy / 60.0, 0.0);
    if (spatial) {
        pos.z = xyz.z / depth;
        motion.z = (vel.z / 60.0) / depth;
    }
    vec3 forward = heading(motion, vel.w);
    vec3 side = vec3(-forward.y, forward.x, 0.0);
    if (dot(side, side) < 1e-8) { side = vec3(forward.z, 0.0, -forward.x); }
    side = normalize(side);
    float weight = clamp(inputWeight * 0.01, 0.0, 1.0);
    vec3 center = pos + forward * (cos(sensorAngle) * sensorDistance);
    float span = sin(sensorAngle) * sensorDistance;
    float front = sense(pos + forward * sensorDistance, weight);
    float left = sense(center - side * span, weight);
    float right = sense(center + side * span, weight);

    float turn = 0.0;
    vec3 tangent = side;
    float turnLimit = turnSpeed * moveSpeed;
    if (spatial) {
        vec3 up = cross(forward, side);
        float above = sense(center + up * span, weight);
        float below = sense(center - up * span, weight);
        float peak = max(max(left, right), max(above, below));
        if (peak > front) {
            vec2 slope = vec2(right - left, above - below);
            if (dot(slope, slope) > 1e-16) {
                vec2 axis = normalize(slope);
                tangent = side * axis.x + up * axis.y;
            } else {
                // Break a symmetric fork without biasing motion to an axis.
                float azimuth = (vel.w + time) * TAU;
                tangent = side * cos(azimuth) + up * sin(azimuth);
            }
            float contrast = clamp((peak - front) / max(peak, 1e-6), 0.0, 1.0);
            turn = min(turnLimit, sensorAngle) * contrast;
        }
    } else if (front < left && front < right) {
        turn = sin((vel.w + 3.0 * time) * TAU) * turnLimit;
    } else if (left >= front && left > right) {
        turn = -turnLimit;
    } else if (right >= front && right > left) {
        turn = turnLimit;
    }

    float speedScale = 1.0;
    if (weight > 0.0) {
        float brightness = clamp(fieldValue(pos.xy), 0.0, 1.0);
        speedScale = mix(1.0, mix(1.8, 0.35, brightness), weight);
    }
    vec3 direction = forward * cos(turn) + tangent * sin(turn);
    vec3 delta = direction * (moveSpeed * 0.001 * speedScale);
    // Propulsion sets the final velocity. Correct any displacement already
    // applied this step in the same unit domain used for steering.
    vec3 advance = particleAdvanced != 0 ? delta - motion : delta;
    vec2 newXY = fract(pos.xy + advance.xy + vec2(1.0));
    float newZ = (fract(pos.z + advance.z + 0.5) - 0.5) * depth;
    vec3 velocity = vec3(delta.xy, delta.z * depth) * 60.0;
    outXYZ = vec4(newXY, newZ, xyz.w);
    outVel = vec4(velocity, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(newXY) : base;
    outBaseColor = keptBaseColor(base);
}
