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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

// Surface distance, inlay coordinate and material mask.
vec3 field(vec3 atPoint, float t) {
    vec3 q = atPoint;
    q.x += (0.08 + 0.24 * mid) * sin(0.72 * q.z + t);
    q.y += 0.12 * cos(t);
    float z = q.z + t / TAU;
    vec2 v = vec2(abs(q.x) - 1.0, cell(z));
    float taper = 0.16 + 0.11 * bass + 0.037 * cos(4.0 * q.y) + 0.102 * smoothstep(0.95, 1.23, abs(q.y));
    float pillar = length(v) - taper;
    float d = min(pillar, 1.24 - abs(q.y)) - 0.011;
    float mark = q.y * 0.34 + 0.76 * v.y + 0.077 * sin(13.0 * angleOf(v));
    return vec3(d, mark, 1.0 - smoothstep(1.167, 1.226, abs(q.y)));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec3 rd = normalize(vec3(p, 1.38));
    float travel = 0.055;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 67; i++) {
        pos = rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.63);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.253 * travel);
    col = pigment(0.08 * cos(0.7 * travel + t)) * (haze * (0.11 + 0.39 * glow) + 0.017);
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float tint = 0.73 * (0.069 * pos.z + 0.04 * pos.y);
        float span = 0.037 + 0.049 * treble;
        float tracer = span + pixel * 1.9 / max(0.22, facing);
        float line = bell(cell(mark + t / TAU) / tracer) * span / tracer;
        vec3 surface = pigment(tint) * (0.19 + 0.82 * diffuse + 0.83 * sheen + 1.71 * line);
        surface += pigment(tint + 0.21) * (0.136 + 0.92 * rim + 0.48 * specular);
        surface += vec3(0.87 * specular + 0.349 * line * line);
        surface *= 0.149 + 0.98 * material;
        surface += pigment(0.02) * (1.0 - material) * 0.73 * bell(23.0 * cell(pos.x * 1.34)) * specular;
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }
    col += pigment(0.193) * 0.168 * bell(length(p) * 7.9);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
