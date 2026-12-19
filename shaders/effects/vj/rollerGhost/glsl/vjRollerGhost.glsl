#version 300 es
precision highp float;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}


uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
uniform sampler2D inputTex;
out vec4 fragColor;

const float TAU = 6.28318530718;

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    if (nmExtendedColor) { return nmP3Linear(dye * dye + vec3(0.016, 0.008, 0.028)); }
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    float drift = 0.091 * sin(2.6 * p.x - 2.0 * t + 0.87 * cos(t - 4.31 * p.x)) + 0.024 * sin(8.3 * p.x + 3.0 * t);
    float bar = 1.74 * p.y - 4.0 * t / TAU + drift;
    float lane = floor(bar);
    float roll = bell(5.7 * cell(bar + 0.5));
    vec2 q = p;
    q.x += (0.23 + 0.18 * 0.43) * sin(TAU * lane * 0.25 + 3.0 * t + 1.19 * sin(t - 3.71 * p.x)) * roll;
    q.y += 0.24 * 0.12 * sin(p.x * 6.0 - t) * roll;
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = cell(bar + 0.5);
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.085 + 0.127 * 0.16);
    vec2 faintUV = vec2(0.5) + (p - vec2(0.25 + 0.15 * sin(2.0 * t), 0.081 * cos(3.0 * t))) * ratio * 0.5;
    vec4 ghost = texture(inputTex, vec2(1.0) - abs(fract(faintUV * 0.5) * 2.0 - vec2(1.0)));
    // An empty reflection contributes no pigment or attenuation.
    float ghostWeight = min(1.0, ghost.a / max(sampleColor.a, 0.000001));
    vec3 reflection = pigment(0.32 + 0.19 * sin(t)) * ghost.rgb / max(ghost.a, 0.000001);
    col = mix(col, reflection * 1.42, 0.56 * roll * ghostWeight);
    col += (0.21 + 0.36 * 0.16) * neon(boundary, 0.021, 0.17);

    float scan = 0.5 + 0.5 * cos(34.0 * TAU * bar);
    col += pigment(0.58) * (0.17 + 0.36 * scan) * roll * bell(11.0 * (boundary - 0.098));

    float tape = abs(boundary) - 0.137;
    float dust = densityAt(vec2(37.0 * p.x + 3.0 * sin(t - 3.7 * p.y), 28.0 * p.y + cos(3.0 * t + 3.41 * p.x)));
    float skip = smoothstep(0.31, 0.72, dust);
    float shift = bell(39.0 * tape) * skip;
    col *= 1.0 - ghostWeight * shift * 0.64;
    col += reflection * shift * (0.49 + 0.16) * ghostWeight;
    col += pigment(0.14) * (0.13 + 0.87 * scan) * bell(89.0 * (tape - 0.029)) * skip * ghostWeight;

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
