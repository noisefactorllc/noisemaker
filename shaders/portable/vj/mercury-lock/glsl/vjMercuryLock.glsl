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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (int i = 0; i < 9; i++) {
        float z = (8.0 - float(i) + fract(-1.0 * t / TAU)) / 9.0;
        float gate = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        float u = TAU * z;
        vec2 q = p * exp(4.3 * z - 1.7);
        q = rot(q, t + (0.34 + mid) * sin(u));
        q.y += 0.27 * sin(t + u);
        float d = min(length(q - vec2(0.0, 0.24)) - 0.6, box(q + vec2(0.0, 0.52), vec2(0.21 + bass * 0.11, 0.62)));
        float light = 4.0 * q.y - 2.0 * q.x + u;
        vec3 glass = enamel(d, 0.032 + 0.029 * bass, 0.21 * z + 0.035 * sin(light), light);
        float chase = ridge(cos(light - 2.0 * t));
        glass += (0.16 + 0.83 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, 0.27 - 0.12 * z);
        vec2 dial = q - vec2(0.0, 0.24);
        float teeth = cell(32.0 * angleOf(dial) / TAU) * 0.13;
        float tick = box(vec2(length(dial) - 0.725, teeth), vec2(0.039, 0.006));
        float pin = box(vec2(abs(q.x) - 0.33 - 0.11 * bass, q.y + 0.72 + 0.17 * cos(t + u)), vec2(0.05, 0.085));
        glass += neon(min(tick, pin), 0.008, 0.17) * smoothstep(0.38, 0.54, q.y + 0.72) + enamel(pin, 0.022, 0.13, light);
        float housing = 1.0 - smoothstep(0.13, 0.22, abs(d));
        col *= 1.0 - 0.94 * housing * gate;
        col += gate * (1.33 - 1.18 * z) * glass;
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
