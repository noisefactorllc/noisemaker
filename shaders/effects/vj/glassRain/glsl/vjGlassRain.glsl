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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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



void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Mirror at the source edges before shading in straight color.
    float pane = 4.3 * p.x + 0.15 * sin(2.0 * t + 2.3 * p.y);
    float id = floor(pane);
    float surge = 3.0 * t + 4.13 * id + 1.26 * sin(t - 1.79 * id);
    float stride = 1.73 + 1.26 * pulse(8.16 * id);
    float flow = (2.0 + floor(4.0 * pulse(id * 7.17))) * (t + 0.37 * sin(2.0 * t + 2.9 * id)) / TAU;
    float run = p.y * stride + flow + 0.22 * sin(surge) + 0.079 * sin(2.0 * surge);
    float release = pulse(surge + 1.71 * sin(3.7 * id));
    float size = pulse(id * 7.45 + 1.38 * sin(2.0 * t));
    vec2 bead = vec2(fract(pane) - 0.5, cell(run));
    float r0 = 0.123 + 0.153 * size * size + 0.032 * release + 0.069 * 0.18;
    float stretch = 0.87 + 0.327 * release + 0.181 * 0.24;
    float taper = 1.0 + 0.333 * smoothstep(0.0, r0, bead.y);
    vec2 lens = vec2(bead.x * stretch * taper, bead.y / stretch);
    float trailY = 0.175 + 0.19 * release;
    float bend = 0.041 * cos(surge);
    vec2 trail = (bead - vec2(bend, trailY)) * (2.78 + 1.08 * release);
    vec2 spray = (bead - vec2(0.281 + 0.056 * size, 0.241 * cos(id + t))) * 4.27;
    float drop = length(lens);
    float neck = clamp(0.5 + 6.0 * (drop - length(trail)), 0.0, 1.0);
    drop = mix(drop, length(trail), neck) - 0.082 * neck * (1.0 - neck);
    lens = mix(lens, trail, neck);
    if (length(spray) < drop) { lens = spray; drop = length(spray); }
    // Follow each bead across the vertical cell edge and let the film dry before the next one.
    float age = fract(run + 0.08) - 0.08;
    float track = bead.x - bend * smoothstep(0.0, 0.14, age);
    float wet = bell(track / (0.042 + 0.052 * size)) * smoothstep(0.09, trailY, age);
    wet *= (1.0 - smoothstep(0.38 + 0.23 * release, 0.91, age)) * (1.0 - smoothstep(0.24, 0.42, abs(track)));
    vec2 q = p - lens * (0.51 + 0.29 * 0.24) * (1.0 - smoothstep(r0 - 0.065, r0, drop));
    q -= vec2(1.81 * track, 0.093 * sin(9.1 * age - surge)) * wet;
    vec2 ratio = vec2(resolution.y / resolution.x, 1.0);
    vec2 sourceUV = vec2(0.5) + q * ratio * 0.5;
    vec2 uv = vec2(1.0) - abs(fract(sourceUV * 0.5) * 2.0 - vec2(1.0));
    vec4 sampleColor = texture(inputTex, uv);
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.000001);
    float luma = dot(base, vec3(0.2126, 0.7152, 0.0722));
    float boundary = drop - r0;
    float tint = 0.169 * luma + 0.067 * sin(t);
    float ink = bell(12.0 * boundary);
    col = base * (1.08 + 0.36 * luma);
    col += pigment(tint) * ink * (0.11 + 0.43 * 0.16);
    float spot = length(lens + r0 * vec2(0.41 + 0.13 * sin(t), -0.53));
    col += neon(boundary, 0.016, 0.031 + 0.34 * size) * (0.14 + 0.29 * 0.16);
    col += vec3(1.73 * bell(spot / 0.042)) * (1.0 - smoothstep(-0.03, 0.0, boundary));

    float caustic = length(lens - r0 * vec2(0.34, -0.46));
    col += pigment(0.53) * (1.16 * bell(27.0 * caustic) + (0.27 + 0.32 * release) * wet);

    vec2 n = lens / r0;
    float z = sqrt(max(0.0, 1.0 - dot(n,n)));
    float highlight = bell(24.0 * (n.y + 0.61 * z + 0.14 * n.x));
    float edge = abs(drop / r0 - 0.87);
    float shade = smoothstep(0.23, 0.96, n.y + 0.17) * smoothstep(0.01, 0.34, z);
    col *= 1.0 - 0.61 * shade - 0.27 * bell(22.0 * edge);
    col += (pigment(0.11 + size * 0.26) + vec3(0.26)) * highlight * z * (0.33 + 1.79 * luma);

    // Carry linear light and coverage separately until the final resolve.
    if (nmExtendedColor) { fragColor = vec4(clamp(col, vec3(-128.0), vec3(128.0)), sampleColor.a); return; }
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), sampleColor.a);
}
