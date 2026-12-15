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

    // Sort vaults back to front. A rib interrupts the colored glass behind it.
    float depth = length(p);
    col = pigment(0.13) * (0.13 * bell(depth * 3.6) + 0.023);
    for (int i = 0; i < 10; i++) {
        float z = (9.0 - float(i) + fract(-t / TAU)) / 10.0;
        float gate = smoothstep(0.0, 0.15, z) * (1.0 - smoothstep(0.81, 1.0, z));
        vec2 q = rot(p, 0.21 * sin(t + z * 4.3) + 0.46 * mid * sin(5.0 * z + t)) * exp(4.28 * z - 1.48);
        q.x = abs(q.x);
        float spring = 0.23 + 0.08 * sin(t + 2.0 * z);
        float span = 0.91 + 0.13 * bass;
        float arch = length(vec2(q.x + 0.31, max(0.0, q.y + spring))) - span;
        float rib = abs(arch) - 0.05;
        float lit = 9.0 * q.y + 6.0 * q.x - 2.0 * t;
        vec3 frame = enamel(rib, 0.021, 0.29 * z, lit) + 0.38 * neon(arch, 0.004, 0.42);
        vec2 rosette = q - vec2(span - 0.31, -spring - 0.15);
        float rose = length(rosette);
        float roseAngle = angleOf(rosette);
        float spoke = 0.045 * cos(7.0 * roseAngle + t + 2.0 * z);
        frame += neon(rose - 0.133, 0.009, 0.22) + 0.71 * neon(rose - 0.067 - spoke, 0.006 + 0.006 * treble, 0.47);
        frame += pigment(0.035) * bell(rose * 14.0) * (0.37 + treble);
        float cutoff = smoothstep(-0.93, -0.62, q.y);
        float stud = length(vec2(arch, cell(lit * (3.0 / TAU)) * 0.19));
        frame += neon(stud - 0.009, 0.005, 0.48) * (0.24 + treble);
        float rail = max(abs(q.y + 0.71), 0.34 - q.x);
        frame += neon(rail, 0.009, 0.075);
        col *= 1.0 - gate * 0.93 * cutoff * (1.0 - smoothstep(0.0, 0.055, rib));
        col += gate * (1.16 - z) * frame * cutoff;
    }
    col += vec3(0.26, 0.54, 0.95) * bell(45.0 * p.x) * bell(13.0 * p.y);

    // Removing the dark field changes coverage while preserving premultiplied radiance.
    vec3 rgb = vec3(1.0) - exp(-max(col, vec3(0.0)));
    float peak = max(rgb.r, max(rgb.g, rgb.b));
    float alpha = mix(peak, 1.0, backdrop);
    fragColor = vec4(rgb, alpha);
}
