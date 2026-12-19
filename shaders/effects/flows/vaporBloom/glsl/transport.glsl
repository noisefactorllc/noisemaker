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

vec2 turn(vec2 p, float a) {
    return p * cos(a) + vec2(-p.y, p.x) * sin(a);
}

// The initial volume contains two folded caps and their trailing wisps.
// Warping the material coordinates retains translucent, rolled-over rims.
float prefill(vec3 q, float side, float t) {
    vec3 start = originAt(side, t);
    vec3 d = q - start;
    float height = 0.318 - 0.058 * side + 0.04 * sin(t + side);
    vec2 lean = vec2(-0.11 * side, 0.071 * side) * smoothstep(0.0, height, d.y);
    vec2 axis = d.xz - lean;
    axis += vec2(0.045 * sin(17.0 * d.y + 2.0 * side + t), 0.038 * cos(18.0 * d.y + side - t));
    float span = 0.117 + 0.076 * width;
    vec2 section = vec2(length(axis) / span, (d.y - height) / span);
    vec2 pivot = vec2(0.756, -0.13);
    vec2 offset = section - pivot;
    section = pivot + turn(offset, (1.8 + 4.2 * swirl) * exp(-2.44 * dot(offset, offset)));
    float rr = dot(section, section * vec2(0.72, 1.62));
    float membrane = exp(-19.0 * (rr - 0.73) * (rr - 0.73));
    float cap = 0.16 * exp(-1.67 * rr) + 0.48 * membrane;
    float stemWidth = 0.024 + 0.052 * width + 0.016 * smoothstep(0.06, height, d.y);
    float r = dot(axis, axis) / (stemWidth * stemWidth);
    float stem = 0.22 * exp(-r) + 0.36 * exp(-6.0 * (r - 0.86) * (r - 0.86));
    stem *= smoothstep(-0.077, 0.045, d.y) * (1.0 - smoothstep(height - 0.096, height, d.y));
    return cap + stem * (1.0 - cap);
}

vec3 initialMaterial(vec3 q, float t) {
    vec3 p = q + 0.037 * sin(18.0 * q.yzx + vec3(t, -t, 0.73)) * cos(12.0 * q.zxy);
    p += 0.019 * cos(36.0 * p.zxy - vec3(t)) * sin(23.0 * p.xyz + vec3(0.68));
    p += 0.007 * sin(66.0 * p.yzx + 47.0 * p.zxy + vec3(t));
    float warm = prefill(p, -1.0, t);
    float cool = prefill(p, 1.0, t);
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
    float warm = sourceAt(q, -1.0, t);
    float cool = sourceAt(q, 1.0, t);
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
