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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    q = vec3(rot(q.xy, 0.43 * q.z + 0.61 * mid + sin(t) * 0.29), q.z);
    float z = q.z + t / TAU;
    vec2 v = abs(q.xy);
    float hole = -box(v, vec2(0.77, 0.54)) + 0.076;
    float plate = max(hole, abs(cell(z)) - 0.079 - 0.071 * bass);
    float d = min(plate, 1.89 - max(v.x, v.y)) - 0.038;
    float mark = v.x * 0.89 - v.y * 0.9 + 0.29 * cos(TAU * z);
    return vec3(d, mark, bell(15.0 * (hole - 0.02)));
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
        float stride = max(0.34 * pixel, hit.x * 0.46);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.378 * travel);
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
        float tint = 0.73 * (0.07 * travel + mark * 0.09);
        float span = 0.037 + 0.049 * treble;
        float tracer = span + pixel * 1.9 / max(0.22, facing);
        float line = bell(cell(mark + t / TAU) / tracer) * span / tracer;
        vec3 surface = pigment(tint) * (0.19 + 0.82 * diffuse + 0.83 * sheen + 1.71 * line);
        surface += pigment(tint + 0.21) * (0.136 + 0.92 * rim + 0.48 * specular);
        surface += vec3(0.87 * specular + 0.349 * line * line);
        surface *= 0.29 + 0.39 * facing;
        surface += pigment(0.29) * (0.36 + 0.71 * treble) * material * material
            + vec3(0.41) * ridge(material) * (0.29 + 0.71 * diffuse);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }
    col += pigment(0.193) * 0.168 * bell(length(p) * 7.9);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
