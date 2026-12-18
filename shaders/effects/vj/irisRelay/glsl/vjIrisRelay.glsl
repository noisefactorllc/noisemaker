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
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform sampler2D inputTex;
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

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}



void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    float tilt = 0.71 * sin(t);
    vec2 turn = rot(p, 0.31 * cos(t));
    float projection = max(0.34, 1.0 + 0.31 * turn.y * sin(tilt));
    vec2 disk = vec2(turn.x, turn.y / cos(tilt)) / projection;
    float r = length(disk);
    float ring = 0.46 + 0.27 * sin(2.0 * t) + 0.31 * bass;
    vec2 rotateUV = rot(disk, t / 3.0 + 0.36 * sin(2.0 * t + r * 2.1) + mid);
    float blade = cell(angleOf(rotateUV) * 9.0 / TAU);
    float curl = blade * 1.82;
    float bevel = sqrt(max(0.0, 1.0 - curl * curl));
    float rise = 0.174 * bevel * smoothstep(ring, ring + 0.189, r);
    vec2 q = fold(rotateUV, 9.0) * (1.0 - rise);
    q = mix(p, (q - vec2(0.72 + 0.26 * sin(3.0 * t), 0.21 * cos(2.0 * t))) * 1.14, smoothstep(ring, ring + 0.076, r));
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = r - ring;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    float cover = smoothstep(0.021, 0.053, boundary);
    col *= 1.0 - cover * (0.39 + blade * 0.69);
    col += cover * neon(abs(blade) - 0.487, 0.019, 0.41) * (0.27 + 0.62 * treble);
    col += neon(boundary, 0.014, 0.084) * (0.81 + treble);

    float catchLight = bell(29.0 * (blade + 0.21 * cos(6.0 * r - 3.0 * t)));
    col += pigment(0.5 * blade + 0.08) * cover * (0.14 + treble) * catchLight;
    col += pigment(0.53) * bell((boundary - 0.124) * 38.0) * (0.52 + luma);

    vec3 n = normalize(vec3(rot(vec2(curl, 0.19 * sin(4.7 * r)),angleOf(disk)), bevel));
    float shine = ridge(dot(n, normalize(vec3(0.48, 0.71, 0.59 + 0.2 * sin(t)))));
    float depth = smoothstep(0.0, 0.324, boundary);
    col *= 1.0 - cover * (0.671 * (1.0 - bevel) + 0.3 * (1.0 - depth));
    col += cover * (pigment(0.16) + vec3(0.34)) * shine * (0.316 + 0.83 * depth);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
