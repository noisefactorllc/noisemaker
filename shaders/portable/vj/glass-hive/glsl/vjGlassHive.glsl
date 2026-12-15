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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

// Recessed wall panels, grilles, and travelling lights at successive depths.
vec3 gallery(vec2 uv, float t, float tint, float corners) {
    vec2 ray = rot(uv, 0.19 * sin(t));
    float a = atan(ray.y, ray.x + 0.000001);
    float sector = TAU / corners;
    float local = fract(a / sector + 0.5) - 0.5;
    float span = max(0.045, length(ray) * cos(sector * local));
    float travel = 2.6 / span + 0.77 * sin(t);
    vec2 panel = vec2((local + floor(a / sector + 0.5)) * 5.0, travel);
    vec2 id = floor(panel);
    id.x = fract(id.x / (5.0 * corners)) * (5.0 * corners);
    float depth = seedAt(floor(id + vec2(0.1)));
    vec2 seam = abs(fract(panel) - vec2(0.5));
    float gap = max(seam.x, seam.y);
    float light = ridge(cos(2.0 * travel - 5.0 * t));
    float gate = smoothstep(0.24, 0.84, span);
    float groove = bell(71.0 * (gap - 0.435));
    float slit = bell(131.0 * (seam.x - 0.33)) * step(0.68, depth);
    vec3 plate = pigment(tint + 0.27 * depth) * (0.046 + 0.28 * depth * depth) * (1.0 - smoothstep(0.43, 0.5, gap));
    plate += pigment(tint + 0.39) * (0.054 + 0.42 * light) * groove;
    plate += (pigment(tint + 0.17) + vec3(0.31)) * (0.21 + 1.84 * light) * slit;
    return plate * gate;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    // A field of hexagonal baffles turns behind the growing cells.
    vec2 farCell = fold(rot(p, -0.33 * sin(2.0 * t)), 6.0);
    float depth = log(0.12 + farCell.x);
    float tier = cell(2.2 * depth + 4.0 * t / TAU);
    float edge = abs(farCell.y) / (farCell.x + 0.01);
    col += pigment(0.51) * (0.06 + 0.78 * bell(12.0 * tier)) * (0.12 + ridge(cos(11.0 * edge))) * smoothstep(0.38, 1.06, farCell.x);

    vec2 q = rot(p * (1.12 + 0.39 * cos(2.0 * t)), t + 0.29 * sin(2.0 * t));
    vec2 qBase = q;
    float weight = 1.0;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        q = (1.7 + 0.18 * sin(2.0 * t - k)) * fold(q, 6.0) - vec2(1.0 + 0.13 * bass, 0.26);
        q = rot(q, 0.3 + 0.16 * mid + 0.42 * sin(2.0 * t - 0.5 * k));
        vec2 v = abs(q);
        float d = max(v.y, dot(v, vec2(0.8660254, 0.5))) - 0.41;
        float s = angleOf(q);
        float tint = 0.13 * k + 0.122 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.026 + 0.021 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.16 + 0.63 * spark);
        col += weight * pigment(tint) * (1.0 - smoothstep(-0.025, 0.0, d)) * (0.09 + 0.22 * pulse(4.0 * q.x - t));
        float bezel = bell(47.0 * (d + 0.061));
        float cut = ridge(cos(6.0 * s + t + 0.4 * k));
        col += weight * pigment(tint - 0.13) * bezel * (0.13 + cut);
        weight *= 0.74 * (0.38 + 0.62 * smoothstep(0.031, 0.131, abs(d)));
    }
    float portal = fold(qBase, 6.0).x - 0.204 - 0.071 * sin(3.0 * t) - 0.047 * bass;
    col *= smoothstep(0.0, 0.046, portal);
    col += enamel(portal, 0.033, 0.31, t + angleOf(qBase) * 6.0);

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.052, 6.0) * transmission;
    col *= 0.66;

    vec2 gem = rot(qBase, -3.0 * t) / max(0.02, fold(qBase, 6.0).x - portal);
    vec2 face = fold(gem, 6.0);
    float sector = angleOf(gem);
    float facet = cos(sector * 6.0 + 3.2 * face.x);
    float crown = face.x + 0.51 * face.y;
    float split = step(0.38, crown);
    float shine = ridge(cos(3.0 * sector - t + 0.71 * split));
    vec3 jewel = pigment(0.37 + 0.13 * facet + 0.27 * split) * (0.19 + 1.62 * shine);
    jewel += (vec3(0.32) + pigment(0.16)) * (bell(61.0 * face.y) + 2.1 * bell(48.0 * (crown - 0.38))) * (0.108 + shine);
    col = mix(jewel, col, smoothstep(0.56, 0.63, face.x));
    col += pigment(0.32) * bell(22.0 * (face.x - 0.61));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
