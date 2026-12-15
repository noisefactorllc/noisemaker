#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform float backdrop;
out vec4 fragColor;

const float TAU = 6.28318530718;

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, mid * 0.5 - 0.22 * cos(t)), point.z);
    q = vec3(q.x, rot(q.yz, 0.51 * cos(t) + 0.28));
    vec2 v = fold(q.yz, 6.0);
    float lift = 0.54 + 0.12 * bass + 0.09 * cos(q.x * 4.0 + t);
    float beam = box(v - vec2(lift, 0.0), vec2(0.11, 0.135));
    float d = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.86, max(length(q.yz) - 0.157, abs(q.x) - 1.16));
    float stripe = q.x + length(q.yz);
    return vec2(d, stripe);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec3 ray = normalize(vec3(p, -2.27));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    float travel = 1.94;
    float cone = 1.0 / (2.27 * zoom * resolution.y);
    float closest = 1.0;
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0);
    col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
    vec3 haze = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.z - v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 2.0 - t / TAU);
        float line = bell(cut / (0.038 + 0.048 * treble + pixel * 3.0));
        float shade = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.063 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.27 + 0.085 * s) * (1.7 * rim * rim + (1.06 + treble) * line);
        col += vec3(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * treble) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        col = mix(haze, col, coverage);
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
