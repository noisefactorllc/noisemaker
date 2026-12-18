#version 300 es
precision highp float;
precision highp sampler2D;

// Agent update pass - samples pre-convolved U field
// Much faster than O(n²) as field is already computed

uniform sampler2D xyzTex;     // Particle positions
uniform sampler2D velTex;     // Particle velocities
uniform sampler2D rgbaTex;    // Particle colors
uniform sampler2D fieldTex;   // Pre-convolved U field (from convolve pass)

uniform vec2 resolution;
uniform float particleDepth;

// Growth parameters
uniform float muG;       // Target density (growth peak)
uniform float sigmaG;    // Growth width

// Repulsion parameters
uniform float repulsion; // Repulsion strength

// Motion parameters
uniform float dt;        // Time step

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

// Growth function G(u) = exp(-((u - μ) / σ)²)
float growth(float u, float mu, float sigma) {
    float x = (u - mu) / sigma;
    return exp(-x * x);
}

// Derivative of growth: dG/du = G(u) * (-2(u-μ)/σ²)
float growthDerivative(float u, float mu, float sigma) {
    float G = growth(u, mu, sigma);
    return G * (-2.0 * (u - mu)) / (sigma * sigma);
}

// Reconstruct density at this depth from the shell's circular moments.
float densityAt(vec2 uv, vec2 moment) {
    vec3 field = textureLod(fieldTex, fract(uv), 0.0).rgb;
    return field.r + dot(field.gb, moment);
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

    float height = 0.0;
    vec2 moment = vec2(0.0);
    if (spatial) {
        height = xyz.z / depth;
        float phase = height * TAU;
        moment = 0.9 * vec2(cos(phase), sin(phase));
    }
    vec2 uv = xyz.xy;
    vec3 field = textureLod(fieldTex, uv, 0.0).rgb;
    float U = field.r + dot(field.gb, moment);

    // Finite differences in the image plane. The depth derivative is
    // analytic and already measured in units of a whole depth period.
    vec2 texelSize = 1.0 / vec2(textureSize(fieldTex, 0));
    vec2 dx = vec2(texelSize.x, 0.0);
    vec2 dy = vec2(0.0, texelSize.y);
    vec2 gradXY = vec2(
        (densityAt(uv + dx, moment) - densityAt(uv - dx, moment)) / (2.0 * texelSize.x),
        (densityAt(uv + dy, moment) - densityAt(uv - dy, moment)) / (2.0 * texelSize.y)
    );
    float gradZ = TAU * dot(field.gb, vec2(-moment.y, moment.x));
    float worldScale = min(resolution.x, resolution.y) * 0.05;
    vec3 gradU = vec3(gradXY / worldScale, gradZ);

    // Gradient flow towards the target density with local repulsion.
    float dGdU = growthDerivative(U, muG, sigmaG);
    vec3 force = dGdU * gradU - repulsion * gradU;
    float forceMag = length(force);
    if (forceMag > 10.0) {
        force = force / forceMag * 10.0;
    }

    vec3 delta = force * dt * 0.01;
    vec2 newXY = fract(uv + delta.xy + vec2(1.0));
    float newZ = (fract(height + delta.z + 0.5) - 0.5) * depth;
    vec3 velocity = vec3(delta.xy, delta.z * depth) * 60.0;
    outXYZ = vec4(newXY, newZ, xyz.w);
    outVel = vec4(velocity, vel.w);
    outRGBA = diffuseActive > 0.5 ? selectedDiffuse(newXY) : base;
    outBaseColor = keptBaseColor(base);
}
