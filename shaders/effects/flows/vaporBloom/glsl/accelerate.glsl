#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform float phase;
uniform float motion;
uniform float width;
uniform float swirl;
uniform float buoyancy;
uniform float velocityDecay;
uniform int seed;
uniform bool resetState;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
out vec4 fragColor;

// The nearest-filtered atlas is a grid of 8 by 8 slices. Clamp in
// volume coordinates before packing so a tap can never cross a tile edge.
ivec3 voxel(vec2 coord) {
    ivec2 p = ivec2(coord);
    return ivec3(p.x % 64, p.y % 64, p.x / 64 + 8 * (p.y / 64));
}

ivec2 atlas(ivec3 p) {
    ivec3 q = clamp(p, ivec3(0), ivec3(63));
    return q.xy + 64 * ivec2(q.z % 8, q.z / 8);
}

const ivec3 EX = ivec3(1, 0, 0);
const ivec3 EY = ivec3(0, 1, 0);
const ivec3 EZ = ivec3(0, 0, 1);

const float TAU = 6.28318530718;

// The fourth material channel carries a shared clock for the next tick.
// Quantize the increment to the half-float spacing in [1, 2) so the clock
// survives repeated texture writes, even when the camera time is held.
float sourcePhase(float marker) {
    if (resetState || marker < 0.5) { return 0.0; }
    return marker - 1.0;
}

float cycle(float progress) {
    float u = phase + 0.137 * float(seed - 1) + progress;
    if (motion > 0.0) { u += 0.043 * sin(TAU * time); }
    return TAU * fract(u);
}

vec3 originAt(float side, float t) {
    return vec3(side * (0.132 + 0.047 * cos(2.0 * t - 0.9 * side)) + 0.048 * sin(3.0 * t + side),
                -0.207 + 0.035 * side + 0.038 * sin(2.0 * t + 1.6 * side),
                -0.049 * side + 0.098 * sin(t + 2.2 * side));
}

vec3 axisAt(float side, float t) {
    return normalize(vec3(-0.36 * side + 0.84 * sin(2.0 * t - side), 0.84, 0.33 * side + 0.79 * cos(3.0 * t + side)));
}

// Each burst sheds a short, curved pair of tendrils. Their maxima are
// staggered and neither remains anchored to a fixed point in the volume.
float sourceAt(vec3 q, float side, float t) {
    vec3 d = q - originAt(side, t);
    vec3 axis = axisAt(side, t);
    float y = dot(d, axis);
    vec3 across = normalize(vec3(axis.y, -axis.x, 0.0));
    vec2 r = vec2(dot(d, across), dot(d, cross(axis, across))) / (0.019 + 0.037 * width);
    float twist = side * (25.0 * y + 1.19 * sin(2.0 * t - 12.7 * y));
    vec2 offset = vec2(cos(twist), sin(twist));
    vec2 core = r - 0.69 * offset;
    vec2 curl = r + 1.09 * offset;
    float pulse = smoothstep(-0.68, 0.83, sin(4.0 * t + 1.57 * side + 0.62 * sin(3.0 * t + side)));
    float trail = smoothstep(-0.37, 0.81, sin(6.0 * t - 0.98 * side + 13.0 * y));
    float a = (0.04 + 0.96 * pulse) * exp(-dot(core, core) - 260.0 * y * y);
    float b = (0.06 + 0.69 * trail) * exp(-1.44 * dot(curl, curl) - 341.0 * (y - 0.018) * (y - 0.018));
    return a + b;
}

float interior(vec3 q) {
    vec3 a = abs(q);
    return 1.0 - smoothstep(0.365, 0.491, max(a.x, max(a.y, a.z)));
}

// Each velocity texel stores the positive x, y and z face speeds.
// The three negative faces on the outside of the box are implicit zeros.
vec3 cellVelocity(ivec3 p) {
    vec3 v = texelFetch(velocityTex, atlas(p), 0).xyz;
    if (p.x > 0) { v.x += texelFetch(velocityTex, atlas(p - EX), 0).x; }
    if (p.y > 0) { v.y += texelFetch(velocityTex, atlas(p - EY), 0).y; }
    if (p.z > 0) { v.z += texelFetch(velocityTex, atlas(p - EZ), 0).z; }
    return 0.5 * v;
}

vec3 sampleVelocity(vec3 pos) {
    vec3 q = clamp(pos, vec3(0.0), vec3(63.0));
    ivec3 p = ivec3(floor(q));
    vec3 f = fract(q);
    vec3 a = mix(texelFetch(velocityTex, atlas(p), 0).xyz, texelFetch(velocityTex, atlas(p + EX), 0).xyz, f.x);
    vec3 b = mix(texelFetch(velocityTex, atlas(p + EY), 0).xyz, texelFetch(velocityTex, atlas(p + EX + EY), 0).xyz, f.x);
    vec3 c = mix(texelFetch(velocityTex, atlas(p + EZ), 0).xyz, texelFetch(velocityTex, atlas(p + EX + EZ), 0).xyz, f.x);
    vec3 d = mix(texelFetch(velocityTex, atlas(p + EY + EZ), 0).xyz, texelFetch(velocityTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

// Advect each face at its own position. Neighboring cell centers furnish
// the transverse components on that face, including the depth component.
vec3 carryVelocity(ivec3 p, vec3 faces) {
    vec3 c = cellVelocity(p);
    vec3 x = 0.5 * (c + cellVelocity(p + EX));
    vec3 y = 0.5 * (c + cellVelocity(p + EY));
    vec3 z = 0.5 * (c + cellVelocity(p + EZ));
    x.x = faces.x;
    y.y = faces.y;
    z.z = faces.z;
    vec3 at = vec3(p);
    return vec3(sampleVelocity(at - motion * x).x,
                sampleVelocity(at - motion * y).y,
                sampleVelocity(at - motion * z).z);
}

// Curl of a Gaussian vector potential. The core rises while its
// surrounding annulus turns over, entraining ambient water.
vec3 vortexRing(vec3 d, vec3 axis, float radius) {
    vec3 r = d / radius;
    float rr = dot(r, r);
    return (axis * (1.0 - rr) + r * dot(axis, r)) * exp(-rr);
}

vec3 vortices(vec3 q, float t) {
    vec3 a = normalize(vec3(0.71 + 0.55 * sin(t), 0.84, -0.49));
    vec3 b = normalize(vec3(-0.73, 0.79, 0.38 + 0.71 * cos(t)));
    vec3 r = vortexRing(q - vec3(-0.12, 0.028 + 0.08 * sin(t), 0.06), a, 0.124);
    r += vortexRing(q - vec3(0.128, -0.013 + 0.074 * cos(t), -0.066), b, 0.139);
    vec3 turn = vec3(cos(2.0 * t), 0.0, sin(2.0 * t));
    r += 1.32 * vortexRing(q - vec3(0.095 * cos(t), 0.173, 0.076 * sin(t)), turn, 0.143);
    r += 0.39 * sin(24.0 * q.yzx - vec3(t, -t, 2.0 * t)) * cos(16.0 * q.zxy + vec3(t));
    r += 0.21 * sin(39.0 * q.zxy + vec3(2.0 * t)) * cos(31.0 * q.yzx - vec3(t));
    return swirl * r;
}

vec4 renderAt(vec2 coord) {
    ivec3 p = voxel(coord);
    vec3 q = (vec3(p) - vec3(31.5)) / 64.0;
    vec4 old = texelFetch(velocityTex, atlas(p), 0);
    vec4 dye = texelFetch(dyeTex, atlas(p), 0);
    bool start = resetState || dye.w < 0.5;
    float t = cycle(sourcePhase(dye.w));
    vec3 v = vec3(0.0);
    float warmPressure = 0.0;
    vec3 rings = vortices(q, t);
    if (!start) {
        if (motion <= 0.0) { return old; }
        v = carryVelocity(p, old.xyz) * mix(1.0, velocityDecay * 0.01, motion);
        warmPressure = old.w * 0.78;
        vec3 top = texelFetch(dyeTex, atlas(p + EY), 0).rgb;
        vec3 means = 0.5 * (dye.rgb + top);
        float lift = 0.047 * means.z + 0.009 * means.x - 0.001 * means.y;
        v.y += buoyancy * lift * motion;
    } else {
        v = 0.82 * rings;
    }
    vec3 jets = sourceAt(q, -1.0, t) * axisAt(-1.0, t) + sourceAt(q, 1.0, t) * axisAt(1.0, t);
    v += motion * (0.049 * rings + 0.122 * jets);
    v *= mix(0.77, 1.0, interior(q));
    v *= 1.35 / max(1.35, length(v));
    if (p.x == 63) { v.x = 0.0; }
    if (p.y == 63) { v.y = 0.0; }
    if (p.z == 63) { v.z = 0.0; }
    return vec4(v, warmPressure);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
