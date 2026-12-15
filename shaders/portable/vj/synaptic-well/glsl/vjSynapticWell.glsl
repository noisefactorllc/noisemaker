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
    for (int i = 0; i < 11; i++) {
        float z = (10.0 - float(i) + fract(-2.0 * t / TAU)) / 11.0;
        float gate = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        float u = TAU * z;
        vec2 q = p * exp(4.3 * z - 1.7);
        q.x += 0.26 * cos(u + t) + 0.48 * mid;
        q = rot(q, 0.15 * sin(t + z * 8.0));
        vec2 v = abs(q);
        float d = max(v.y, dot(v, vec2(0.8660254, 0.5))) - 0.79;

        float light = 10.0 * angleOf(q) + t + 4.0 * z;
        vec3 glass = enamel(d, 0.024 + 0.021 * bass, 0.21 * z + 0.035 * sin(light), light);
        float chase = ridge(cos(light - 2.0 * t));
        glass += (0.12 + 0.57 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * treble, 0.27 - 0.12 * z);
        vec2 joint = v - vec2(0.918, 0.0);
        float spoke = fold(joint, 6.0).y;
        float hub = length(joint);
        glass *= 0.36 + 0.64 * smoothstep(0.12, 0.21, hub);
        glass += neon(hub - 0.16, 0.009, 0.16) + neon(spoke, 0.008, 0.12) * bell(8.0 * hub);
        glass += (0.5 + treble) * enamel(hub - 0.038, 0.026, 0.34, u + t);
        float housing = 1.0 - smoothstep(0.14, 0.18, abs(d));
        col *= 1.0 - 0.94 * housing * gate;
        col += gate * (1.18 - 1.04 * z) * glass;
    }

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
