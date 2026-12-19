#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform float phase;
uniform float motion;
uniform float rotation;
uniform float width;
uniform float swirl;
uniform float velocityDecay;
uniform float inputForce;
uniform bool resetState;
uniform int seed;
uniform sampler2D velocityTex;
uniform sampler2D forceTex;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float cycle() {
    float a = phase + 0.137 * float(seed - 1);
    if (motion > 0.0) { a += time; }
    return TAU * fract(a);
}

vec2 rotateFrame(vec2 p, float a) {
    return p * cos(a) + vec2(-p.y, p.x) * sin(a);
}

// The two nozzles inject on opposite sides of the shear layer.
vec2 nozzle(float side, float t) {
    return side * vec2(0.305 + 0.071 * sin(t - 0.73 * side), 0.086 + 0.109 * sin(2.0 * t + 0.82 * side));
}

vec2 jetAxis(float side, float t) {
    return -side * rotateFrame(vec2(1.0, 0.0), 0.12 + 0.39 * sin(3.0 * t - 0.9 * side));
}

vec2 nozzleCoord(vec2 q, vec2 axis) {
    return vec2(dot(q, axis), dot(q, vec2(-axis.y, axis.x)));
}

vec2 eddy(vec2 d, float radius, float spin) {
    vec2 arm = d / radius;
    float falloff = 1.0 / (1.0 + dot(arm, arm));
    return vec2(-arm.y, arm.x) * (spin * falloff * falloff);
}

vec2 current(vec2 q, float t) {
    vec2 left = vec2(-0.154, 0.074 + 0.062 * cos(t));
    vec2 right = vec2(0.157, -0.062 - 0.077 * sin(t));
    vec2 drift = eddy(q - left, 0.247, 1.3) + eddy(q - right, 0.227, 1.45);
    drift += eddy(q + vec2(0.31 + 0.12 * sin(t), 0.19), 0.137, -0.87);
    drift += eddy(q - vec2(0.27 + 0.09 * cos(2.0 * t), 0.22), 0.127, -1.07);
    vec2 slip = q + vec2(0.082 * sin(t - 9.7 * q.y), 0.061 * cos(2.0 * t + 11.1 * q.x));
    drift += 0.074 * vec2(sin(27.0 * slip.y + 2.0 * t), cos(22.0 * slip.x - t));
    // Paired vortices shepherd each new ribbon into the older wake.
    drift += eddy(q - vec2(0.103 * sin(2.0 * t), 0.256 * cos(t)), 0.066, -1.07);
    drift += eddy(q + vec2(0.159 * cos(3.0 * t), 0.167 * sin(t)), 0.078, 0.897);
    drift += 0.106 * vec2(sin(51.0 * slip.y + 3.0 * t), cos(61.0 * slip.x - 5.0 * t));
    return drift * swirl;
}

float luminance(vec2 uv) {
    return dot(textureLod(forceTex, clamp(uv, vec2(0.0), vec2(1.0)), 0.0).rgb, vec3(0.2126, 0.7152, 0.0722));
}

// Surface textures use nearest sampling. Interpolate explicitly so even
// a displacement smaller than half a cell transports the fluid.
vec2 flowAt(vec2 p, vec2 size) {
    vec2 q = clamp(p - vec2(0.5), vec2(0.0), size - vec2(1.0));
    ivec2 a = ivec2(floor(q));
    ivec2 b = min(a + ivec2(1), ivec2(size) - ivec2(1));
    vec2 f = fract(q);
    vec2 first = mix(texelFetch(velocityTex, a, 0).xy, texelFetch(velocityTex, ivec2(b.x, a.y), 0).xy, f.x);
    vec2 last = mix(texelFetch(velocityTex, ivec2(a.x, b.y), 0).xy, texelFetch(velocityTex, b, 0).xy, f.x);
    return mix(first, last, f.y);
}

vec4 renderAt(vec2 coord) {
    vec2 size = vec2(textureSize(velocityTex, 0));
    vec2 pixel = 1.0 / size;
    vec2 uv = coord * pixel;
    float scale = min(size.x, size.y);
    vec4 here = texelFetch(velocityTex, ivec2(coord), 0);
    bool start = resetState || here.w < 0.5;
    float t = cycle();
    float theta = rotation * PI / 180.0;
    vec2 q = rotateFrame((coord - 0.5 * size) / scale, -theta);
    vec2 drift = current(q, t);
    vec2 forcing = vec2(0.0);
    float spread = 0.008 + 0.065 * width;
    for (int i = 0; i < 2; i++) {
        float side = float(2 * i - 1);
        vec2 axis = jetAxis(side, t);
        vec2 local = nozzleCoord(q - nozzle(side, t), axis) / vec2(0.107, spread);
        float pulse = 0.64 + 0.36 * sin(9.0 * t + 1.8 * side);
        forcing += pulse * axis * exp(-dot(local, local));
    }

    // Store east and north face speeds in texels per fixed tick. Interpolate
    // the transverse component at each face before backtracing it.
    vec2 v = vec2(0.0);
    float pressure = 0.0;
    if (!start) {
        vec2 crossOffset = vec2(0.5, -0.5);
        vec2 east = vec2(here.x, flowAt(coord + crossOffset, size).y);
        vec2 north = vec2(flowAt(coord - crossOffset, size).x, here.y);
        v = vec2(flowAt(coord - east * motion, size).x,
                 flowAt(coord - north * motion, size).y);
        v *= mix(1.0, velocityDecay * 0.01, motion);
        pressure = here.z * 0.72;
    }

    vec2 impulse = 0.000464 * drift + 0.00142 * forcing;
    if (start) { impulse = 0.012 * drift + 0.006 * forcing; }
    v += scale * rotateFrame(impulse, theta) * motion;
    if (inputForce > 0.0) {
        vec2 dx = vec2(pixel.x, 0.0);
        vec2 dy = vec2(0.0, pixel.y);
        vec2 slope = vec2(luminance(uv + dx) - luminance(uv - dx), luminance(uv + dy) - luminance(uv - dy));
        v += vec2(-slope.y, slope.x) * (0.008 * scale * motion * inputForce);
    }
    float speedLimit = 0.023 * scale;
    v *= speedLimit / max(speedLimit, length(v));
    if (coord.x + 0.5 >= size.x) { v.x = 0.0; }
    if (coord.y + 0.5 >= size.y) { v.y = 0.0; }
    return vec4(v, pressure, 1.0);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
