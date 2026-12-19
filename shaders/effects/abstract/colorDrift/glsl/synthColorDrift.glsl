#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float currentScale;
uniform float swirl;
uniform float detail;
uniform float lighting;
out vec4 fragColor;

const float PI = 3.14159265359;
const float TAU = 6.28318530718;

float mistHash(ivec2 ij) {
    uint bits = uint(ij.x) * 1597334677u + uint(ij.y) * 3812015801u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    return float((bits ^ (bits >> 16u)) & 16777215u) / 16777216.0;
}

float mistNoise(vec2 p) {
    vec2 id = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    float a = mix(mistHash(ivec2(id)), mistHash(ivec2(id + vec2(1.0, 0.0))), u.x);
    float b = mix(mistHash(ivec2(id + vec2(0.0, 1.0))), mistHash(ivec2(id + vec2(1.0))), u.x);
    return mix(a, b, u.y);
}

vec2 driftFrame(vec2 q) {
    return vec2(0.823 * q.x + 0.568 * q.y, 0.823 * q.y - 0.568 * q.x);
}

// Successive shears advect the same field. The smaller currents follow the
// larger ones, retaining long streaks as the circulation changes direction.
vec2 currentMap(vec2 p, vec2 tide) {
    vec2 q = driftFrame(p);
    q.x += 0.694 * swirl * sin(3.17 * q.y + 1.38 * tide.y + 0.22);
    q.y += 0.211 * sin(3.93 * q.x - 1.28 * tide.x);
    q.x += 0.192 * cos(6.46 * q.y + 0.69 * tide.x - 0.96 * tide.y);
    q.y += 0.117 * sin(5.85 * q.x + 1.34 * tide.y);
    vec2 fine = vec2(mistNoise(q * 3.72 + tide), mistNoise(3.48 * q.yx + vec2(2.01, 11.3) - tide));
    return q + (fine - vec2(0.5)) * (0.074 + detail * 0.119);
}

// Sum only the wisps large enough for the current view.
float streaks(vec2 q, vec2 wind, float footprint) {
    vec2 tide = wind;
    float pixels = footprint;
    vec2 uv = q * vec2(1.13, 3.36);
    float gain = 0.537;
    float brush = 0.0;
    for (int k = 0; k < 5; k++) {
        brush += (mistNoise(uv + tide) - 0.5) * gain * (1.0 - smoothstep(0.26, 0.93, pixels));
        uv = 2.138 * driftFrame(uv) + vec2(0.439, 6.29);
        tide = -0.8 * tide.yx;
        gain *= 0.305 + 0.286 * detail;
        pixels *= 2.138;
    }
    return brush;
}

vec4 scene(vec2 p, float t) {
    vec2 tide = motion * vec2(sin(t-2.3*p.y), 0.62*sin(2.0*t+2.6*p.x));
    vec2 eddy = motion * vec2(cos(2.0*t+3.7*p.y-1.4*p.x), sin(t+2.1*p.x+1.2*sin(2.9*p.y)));
    float pixels = 5.17 / fullResolution.y;
    vec2 uv = 1.02 * p + 0.077 * tide.yx;
    vec2 mapQ = currentMap(uv, tide);
    float warp = streaks(mapQ, tide * 0.32, pixels);
    vec2 q = mapQ + vec2(-0.14, 0.28) * warp;
    vec2 lower = currentMap(0.83 * uv.yx + vec2(0.47, -0.13), vec2(-tide.y, tide.x));
    float undertow = streaks(lower * 0.82, -tide * 0.46, pixels);
    vec2 v = lower + vec2(0.26, -0.41) * undertow;
    float blue = 0.5 + 0.5 * sin(3.26 * v.y + 1.32 * v.x + tide.x - 0.34);
    float green = 0.5 + 0.5 * cos(4.56 * q.y - 1.93 * v.x + 0.81 * tide.y);
    float ember = 0.5 + 0.5 * sin(4.76 * q.x + 3.04 * v.y - 0.51 * tide.y);
    vec3 color = mix(vec3(0.027, 0.045, 0.143), vec3(0.219, 0.091, 0.478), blue);
    color += vec3(0.036, 0.353, 0.333) * (green * green * (0.54 + 0.51 * blue));
    color += vec3(0.328, 0.047, 0.097) * (ember * ember * (1.0 - 0.65 * green));
    color *= 0.83 + 0.74 * undertow;

    // Thin, scattered light at the boundary between overlapping dye clouds.
    float weight = 0.0;
    float moment = 0.0;
    float haze = 0.0;
    for (int i = 0; i < 5; i++) {
        float layerF = 0.25 * float(i);
        float offset = 2.197 * float(i);
        vec2 stream = mix(v, q, layerF);
        stream += 0.117 * tide * (layerF - 0.43) + 0.075 * eddy.yx;
        float swath = (3.89 + 5.774 * (currentScale - 0.5)) * stream.y + sin(2.88 * stream.x + offset + tide.y) + offset;
        float fine = mistNoise(vec2(4.07 * stream.x + offset, 3.53 * swath) + 0.742 * eddy) - 0.5;
        float curl = swath + (0.231 + 0.292 * detail) * fine + 0.54 * mix(undertow, warp, layerF);
        float body = 0.5 + 0.5 * cos(curl);
        float edge = 0.5 + 0.5 * sin(2.11 * curl + 1.18 * warp + tide.x);
        float broad = body * body * body;
        float smoke = broad * (0.367 + 0.387 * edge + 0.23 * fine);
        float wisps = 0.5 + 0.5 * sin(curl * 6.62 + 1.63 * warp + 1.16 * fine);
        float ridge = 0.36 + 0.64 * edge * edge * (0.8 + detail * wisps * wisps);
        float strength = smoke * ridge;
        vec3 farDye = mix(vec3(0.182, 0.143, 0.719), vec3(0.051, 0.884, 0.903), green);
        vec3 nearDye = mix(vec3(0.784, 0.146, 0.584), vec3(1.0, 0.638, 0.318), ember);
        vec3 pigment = mix(farDye, nearDye, smoothstep(0.168, 0.793, layerF));
        pigment += vec3(0.163, 0.193, 0.176) * edge * edge * broad;
        color = color * (1.0 - 0.47 * strength) + pigment * strength * (0.403 + lighting * 0.916);
        weight += strength;
        moment += strength * (0.73 - 0.51 * layerF);
        haze += broad * edge;
    }
    float mist = haze * haze * (0.012 + 0.041 * lighting);
    color += vec3(0.69, 0.796, 0.923) * mist;
    color *= 0.876 + 0.29 * lighting + 0.264 * warp;
    color = color / (vec3(0.877) + 0.297 * color);
    float depth = (moment + 0.149) / (weight + 0.241);
    if (nmExtendedColor) { return vec4(color, depth); }
    return vec4(clamp(color, vec3(0.0), vec3(1.0)), depth);
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
