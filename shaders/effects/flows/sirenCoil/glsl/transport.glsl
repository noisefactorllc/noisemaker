#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform float time;
uniform float phase;
uniform float motion;
uniform float width;
uniform float swirl;
uniform float dyeDecay;
uniform int seed;
uniform bool resetState;
uniform sampler2D velocityTex;
uniform sampler2D dyeTex;
uniform sampler2D predictionTex;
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

vec4 feed(vec3 p, float s, float t, float breadth) {
    float x = p.x;
    float y = p.y;
    float z = p.z;
    float r = length(p);
    float d = length(p.xz-s*(0.145+0.43*y+0.022*cos(2.0*t-17.0*y))*vec2(cos(21.0*y+0.85*sin(t-11.0*y)),sin(21.0*y+0.85*sin(t-11.0*y))));
    float h = d / (breadth * (0.017 + 0.044 * width));
    float gate = 1.0 - smoothstep(0.239,0.343,r);
    float arrival = t - (13.6*y+5.6*s*x+8.8*z) + 1.21*s;
    float pulse = 0.57 + 0.31*sin(arrival) - 0.12*cos(2.0*arrival+0.65*s);
    float intensity = gate * exp(-h*h) * pulse;
    vec3 direction = vec3(4.0*z,0.72,-4.0*x);
    return vec4(direction * intensity, intensity);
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

vec3 reversePrediction(vec3 pos) {
    vec3 q = clamp(pos, vec3(0.0), vec3(63.0));
    ivec3 p = ivec3(floor(q));
    vec3 f = fract(q);
    vec3 a = mix(texelFetch(predictionTex, atlas(p), 0).xyz, texelFetch(predictionTex, atlas(p + EX), 0).xyz, f.x);
    vec3 b = mix(texelFetch(predictionTex, atlas(p + EY), 0).xyz, texelFetch(predictionTex, atlas(p + EX + EY), 0).xyz, f.x);
    vec3 c = mix(texelFetch(predictionTex, atlas(p + EZ), 0).xyz, texelFetch(predictionTex, atlas(p + EX + EZ), 0).xyz, f.x);
    vec3 d = mix(texelFetch(predictionTex, atlas(p + EY + EZ), 0).xyz, texelFetch(predictionTex, atlas(p + EX + EY + EZ), 0).xyz, f.x);
    return mix(mix(a, b, f.y), mix(c, d, f.y), f.z);
}

vec3 materialAt(ivec3 p) {
    return texelFetch(dyeTex, atlas(p), 0).rgb;
}

vec3 lowPlane(ivec3 p) {
    return min(min(materialAt(p), materialAt(p + EX)), min(materialAt(p + EY), materialAt(p + EX + EY)));
}

vec3 highPlane(ivec3 p) {
    return max(max(materialAt(p), materialAt(p + EX)), max(materialAt(p + EY), materialAt(p + EX + EY)));
}

// MacCormack correction recovers fine curls. Limit each pigment and
// temperature independently to its eight upstream donor values.
vec3 transport(ivec3 p, vec3 old) {
    vec3 disp = motion * cellVelocity(p);
    vec3 pred = texelFetch(predictionTex, atlas(p), 0).rgb;
    vec3 reverse = reversePrediction(vec3(p) + disp);
    vec3 corrected = pred + 0.47 * (old - reverse);
    ivec3 a = ivec3(floor(vec3(p) - disp));
    return clamp(corrected, min(lowPlane(a), lowPlane(a + EZ)), max(highPlane(a), highPlane(a + EZ)));
}

vec3 initialMaterial(vec3 q, float t) {
    vec3 p = q + (0.016 + 0.033 * swirl) * sin(18.0 * q.yzx + vec3(t, -t, 0.73)) * cos(12.0 * q.zxy);
    p += 0.019 * cos(36.0 * p.zxy - vec3(t)) * sin(23.0 * p.xyz + vec3(0.68));
    p += 0.007 * sin(66.0 * p.yzx + 47.0 * p.zxy + vec3(t));
    float warm = feed(p,-1.0,t,1.89).w;
    float cool = feed(p,1.0,t,1.89).w;
    float filament = 0.64 + 0.36 * cos(49.0 * p.y + 38.0 * p.z + 3.0 * sin(44.0 * p.x + t));
    float thermal = (0.92 - 0.58 * smoothstep(-0.27, 0.32, p.y)) * (warm + 0.67 * cool);
    return vec3(warm * filament, cool * (1.09 - 0.63 * filament), thermal);
}

// Quench rising smoke inside an undulating dome, before the flat walls
// can accumulate material. Leave the center clear for the next burst.
float envelope(vec3 q, float t) {
    vec3 p = vec3(0.96 * q.x, 1.09 * q.y + 0.029, 0.96 * q.z);
    float wave = 0.023 * sin(14.0 * q.x + t) * cos(17.0 * q.z - t);
    float dome = 1.0 - smoothstep(0.309, 0.461, length(p) + wave);
    return interior(q) * dome;
}

vec4 renderAt(vec2 coord) {
    ivec3 p = voxel(coord);
    vec3 q = (vec3(p) - vec3(31.5)) / 64.0;
    vec4 old = texelFetch(dyeTex, atlas(p), 0);
    float progress = sourcePhase(old.w);
    float t = cycle(progress);
    float edge = envelope(q, t);
    vec3 dye = vec3(0.0);
    if (resetState || old.w < 0.5) {
        dye = initialMaterial(q, t) * edge;
    } else {
        if (motion <= 0.0) { return old; }
        vec3 retention = vec3(dyeDecay * 0.01, dyeDecay * 0.01, 0.958);
        dye = transport(p, old.rgb) * mix(vec3(1.0), retention, motion);
        dye *= mix(1.0, edge, motion);
    }
    float warm = feed(q,-1.0,t,1.0).w;
    float cool = feed(q,1.0,t,1.0).w;
    float streak = 0.76 + 0.24 * sin(81.0 * q.x + 57.0 * q.z + 4.0 * t);
    vec3 supply = vec3(0.265 * warm * streak, 0.259 * cool * (1.52 - streak), 0.273 * warm + 0.212 * cool);
    dye += supply * motion * edge * (vec3(1.0) - dye);
    if (motion > 0.0) {
        float tick = max(1.0, floor(6.0 * motion + 0.5)) / 1024.0;
        progress = fract(progress + tick);
    }
    return vec4(clamp(dye, vec3(0.0), vec3(1.0)), 1.0 + progress);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
