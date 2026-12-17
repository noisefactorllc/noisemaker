#version 300 es
precision highp float;
precision highp sampler2D;
precision highp int;

uniform float particleDepth;

// Standard uniforms
uniform vec2 resolution;
uniform float time;

// Flow parameters
uniform float stride;
uniform float strideDeviation;
uniform float kink;
uniform float quantize;
uniform float inputWeight;
uniform float fieldActive;
uniform float behavior;

// Input state from pipeline (from pointsEmit)
uniform sampler2D heightTex;
uniform sampler2D inputTex;  // Source texture for luminance-based flow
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

const float TAU = 6.283185307179586;
const float RIGHT_ANGLE = 1.5707963267948966;

uint hash_uint(uint seed) {
    uint state = seed * 747796405u + 2891336453u;
    uint word = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
    return (word >> 22u) ^ word;
}

float hash(uint seed) {
    return float(hash_uint(seed)) / 4294967295.0;
}

float srgb_to_linear(float value) {
    if (value <= 0.04045) return value / 12.92;
    return pow((value + 0.055) / 1.055, 2.4);
}

float cube_root(float value) {
    if (value == 0.0) return 0.0;
    float sign_value = value >= 0.0 ? 1.0 : -1.0;
    return sign_value * pow(abs(value), 1.0 / 3.0);
}

float oklab_l(vec3 rgb) {
    float r_lin = srgb_to_linear(clamp(rgb.x, 0.0, 1.0));
    float g_lin = srgb_to_linear(clamp(rgb.y, 0.0, 1.0));
    float b_lin = srgb_to_linear(clamp(rgb.z, 0.0, 1.0));
    float l = 0.4121656120 * r_lin + 0.5362752080 * g_lin + 0.0514575653 * b_lin;
    float m = 0.2118591070 * r_lin + 0.6807189584 * g_lin + 0.1074065790 * b_lin;
    float s = 0.0883097947 * r_lin + 0.2818474174 * g_lin + 0.6302613616 * b_lin;
    return 0.2104542553 * cube_root(l) + 0.7936177850 * cube_root(m) - 0.0040720468 * cube_root(s);
}

float normalized_sine(float value) {
    return (sin(value) + 1.0) * 0.5;
}

// Compute rotation bias based on behavior mode
float computeRotationBias(int behaviorMode, float baseHeading, float rotRand, float time, int agentIndex, int totalAgents) {
    if (behaviorMode <= 0) {
        return 0.0;
    } else if (behaviorMode == 1) {
        return baseHeading;
    } else if (behaviorMode == 2) {
        return baseHeading + floor(rotRand * 4.0) * RIGHT_ANGLE;
    } else if (behaviorMode == 3) {
        return baseHeading + (rotRand - 0.5) * 0.25;
    } else if (behaviorMode == 4) {
        return rotRand * TAU;
    } else if (behaviorMode == 5) {
        int quarterSize = max(1, totalAgents / 4);
        int band = agentIndex / quarterSize;
        if (band <= 0) {
            return baseHeading;
        } else if (band == 1) {
            return baseHeading + floor(rotRand * 4.0) * RIGHT_ANGLE;
        } else if (band == 2) {
            return baseHeading + (rotRand - 0.5) * 0.25;
        } else {
            return rotRand * TAU;
        }
    } else if (behaviorMode == 10) {
        return normalized_sine((time - rotRand) * TAU);
    } else {
        return rotRand * TAU;
    }
}

void main() {
    ivec2 coord = ivec2(gl_FragCoord.xy);
    ivec2 stateSize = textureSize(xyzTex, 0);
    
    // Read input state from pipeline
    vec4 xyz = texelFetch(xyzTex, coord, 0);
    vec4 vel = texelFetch(velTex, coord, 0);
    vec4 rgba = texelFetch(rgbaTex, coord, 0);
    vec4 base = baseColor(coord, rgba, xyz.w);
    
    // Extract components (positions in normalized coords [0,1])
    float px = xyz.x;
    float py = xyz.y;
    float alive = xyz.w;
    
    // Variation is birth-stable. A writer upstream can supply any velocity.
    float rotRand = hash(floatBitsToUint(vel.w));
    float strideRand = vel.w;  // Per-agent stride random [-0.5, 0.5] from pointsEmit
    
    // If not alive, pass through unchanged
    if (alive < 0.5) {
        outXYZ = xyz;
        outVel = vel;
        outRGBA = rgba;
        outBaseColor = keptBaseColor(base);
        return;
    }
    
    // Sample input texture at current position for flow direction
    ivec2 texSize = fieldActive > 0.5 ? textureSize(heightTex, 0) : textureSize(inputTex, 0);
    ivec2 texCoord = ivec2(px * float(texSize.x), py * float(texSize.y));
    texCoord = clamp(texCoord, ivec2(0), texSize - 1);
    vec4 texel = fieldActive > 0.5 ? texelFetch(heightTex, texCoord, 0) : texelFetch(inputTex, texCoord, 0);
    float inputLuma = oklab_l(texel.rgb);
    
    // inputWeight controls how much the input texture influences flow direction
    float weightBlend = clamp(inputWeight * 0.01, 0.0, 1.0);
    float indexValue = mix(0.5, inputLuma, weightBlend);
    
    // Compute rotation bias based on behavior uniform
    float baseHeading = hash(0u) * TAU;
    int behaviorMode = int(behavior);
    int totalAgents = stateSize.x * stateSize.y;
    int agentIndex = coord.x + coord.y * stateSize.x;
    float rotationBias = computeRotationBias(behaviorMode, baseHeading, rotRand, time, agentIndex, totalAgents);
    
    // Final angle based on input texture and kink
    float finalAngle = indexValue * TAU * kink + rotationBias;
    
    if (quantize > 0.5) {
        finalAngle = round(finalAngle);
    }
    
    // Compute actual stride in normalized coords
    // stride uniform is in 1/10th of pixels at 1024 resolution
    float scale = max(max(resolution.x, resolution.y) / 1024.0, 1.0);
    float devFactor = 1.0 + strideRand * 2.0 * strideDeviation;
    float actualStride = max(0.0001, (stride * 0.1) * scale * devFactor / max(resolution.x, resolution.y));
    
    // Bend streamlines through the field. The phase is continuous across
    // the depth seam and the elevation preserves the chosen stride.
    vec3 direction = vec3(sin(finalAngle), cos(finalAngle), 0.0);
    if (particleDepth > 0.0) {
        float phase = TAU * (xyz.z / particleDepth + time);
        float yaw = finalAngle + 0.85 * sin(phase);
        float pitch = 0.82 * sin(TAU * (px + py - time) + finalAngle) + 0.31 * cos(phase - finalAngle);
        direction = vec3(sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch));
    }
    vec3 displacement = direction * actualStride;
    vec3 nextPos = vec3(fract(xyz.xy + displacement.xy), 0.0);
    if (particleDepth > 0.0) {
        nextPos.z = (fract((xyz.z + displacement.z) / particleDepth + 0.5) - 0.5) * particleDepth;
    }
    // Publish pre-wrap motion in normalized units per simulation second.
    outXYZ = vec4(nextPos, xyz.w);
    outVel = vec4(displacement * 60.0, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(nextPos.xy) : base;
    outBaseColor = keptBaseColor(base);
}
