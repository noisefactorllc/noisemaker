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

    // Mirror at the source edges before shading in straight color.
    float seam = p.x - 0.83 * sin(2.9 * p.y + 2.0 * t) - 0.45 * cos(t) - 0.17 * cos(7.0 * p.y - 3.0 * t);
    float amount = smoothstep(-0.05, 0.05, seam);
    vec2 q = mix(p, vec2(-p.x, p.y) * (1.15 + 0.26 * cos(2.0 * t) + 0.41 * bass), amount);
    q += (0.29 + mid * 0.28) * vec2(cos(7.0 * seam + t), sin(t)) * bell(6.0 * seam);
    float curl = sin(18.0 * p.y + 4.0 * t + 2.1 * sin(7.0 * p.y - t));
    float veil = abs(seam) - 0.135 - 0.059 * curl;
    q += vec2(curl, 0.71 * cos(t + 12.0 * p.y)) * bell(21.0 * veil) * (0.071 + 0.064 * mid);
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = seam;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * treble);
    col *= mix(vec3(1.24, 0.82, 0.66), vec3(0.57, 1.09, 1.27), amount);
    float hair = abs(seam) - 0.193 - 0.127 * sin(12.0 * q.y - t);
    col += neon(hair, 0.006, 0.19) * (0.33 + 0.54 * treble);
    col += enamel(boundary, 0.036, 0.016 + 0.463 * amount, t + 4.0 * p.y);

    float bead = ridge(cos(11.0 * p.y - 7.0 * t + sin(5.0 * p.y + t)));
    col += pigment(0.44) * (0.32 + 1.83 * bead) * bell(25.0 * hair);

    float bank = abs(veil + 0.031) - 0.021;
    float mercury = ridge(cos(15.0 * p.y + t + curl));
    col *= 0.24 + 0.76 * smoothstep(-0.023, 0.017, bank);
    col += (pigment(0.51 * amount - 0.11) + vec3(0.16)) * bell(97.0 * bank) * (0.14 + 1.37 * mercury);
    col += vec3(1.53 * bell(74.0 * veil) * bead * bead);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
