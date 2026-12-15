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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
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

// A spherical surface with a moving band of reflected light and a dark limb.
vec3 pearlLight(vec2 st, float tint, float t) {
    float r2 = dot(st, st);
    float z = sqrt(max(0.0, 1.0 - r2));
    vec3 n = vec3(st, z);
    vec3 lamp = normalize(vec3(-0.7 + 0.49 * sin(t), 0.78, 0.6));
    float incidence = max(dot(n, lamp), 0.0);
    vec3 reflected = 2.0 * z * n - vec3(0.0, 0.0, 1.0);
    float band = reflected.y + 0.19 * cos(t + reflected.x * 4.6);
    float spec = max(dot(reflected, lamp), 0.0);
    float rim = 1.0 - z;
    vec3 body = pigment(tint + 0.08 * band) * (0.036 + 0.4 * incidence);
    body += pigment(tint + 0.32) * (0.48 + 0.5 * sin(t + st.x * 3.0)) * rim * rim;
    body += (vec3(0.29) + pigment(tint - 0.12)) * (0.6 * bell(18.0 * band) + 3.5 * pow(spec, 39.0));
    return body;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 windowUV = p;

    // Track a moving row of clockwork planets along their undulating equator.
    p.x -= 3.552 * t / TAU;
    p.y -= 0.22 * sin(p.x * TAU / 3.552 - t);

    vec2 q = p / (1.184 * 0.716);
    q.y *= 1.22;
    float weight = 1.0;
    for (int i = 0; i < 7; i++) {
        float k = float(i);
        q.x = abs(cell(q.x * 0.716)) / 0.716;
        q.y = abs(q.y) - (0.43 + 0.12 * bass);
        q = rot(q, 0.33 + 0.31 * sin(2.0 * t) + 0.25 * mid) * 1.58;
        float d = abs(length(q) - 0.485) - 0.055;
        float s = q.x + 2.0 * q.y;
        float tint = k * 0.11 + 0.15 * cos(s);
        float spark = ridge(cos(5.0 * s - t + k));
        // Stop fine recursive detail at the pixel footprint.
        weight *= 1.0 - smoothstep(0.12, 0.66, length(fwidth(q)));
        col += weight * (0.38 + spark + 0.37 * treble) * neon(d, 0.025 + 0.023 * treble, tint);
        col += weight * pigment(tint + 0.11) * bell(8.0 * d) * (0.095 + 0.31 * spark);
        col += weight * pigment(tint) * bell(9.0 * d) * pulse(8.0 * s + t);
        weight *= 0.78;
    }
    float axis = cell(p.x / 1.184) * 1.184;
    float track = length(vec2(axis, 0.69 * p.y)) - 0.552;
    col *= 0.38 * (1.0 - smoothstep(0.89, 1.03, abs(p.y)));
    col += enamel(track, 0.031, 0.04, 5.0 * axis - t) + neon(length(vec2(axis, p.y)) - 0.055, 0.012, 0.29);

    vec2 dial = vec2(axis, 0.69 * p.y);
    float wheel = floor(p.x / 1.184 + 0.5);
    // The row moves by three wheel pitches per turn.
    float spin = 3.0 * t + TAU * (wheel / 3.0);
    float bearing = atan(dial.y, dial.x + 0.00001);
    float dialRadius = length(dial);
    float cut = cos(36.0 * bearing - 12.0 * spin);
    float gear = max(abs(dialRadius - 0.487) - 0.036, 0.012 * (0.13 - cut));
    float spoke = max(0.12 * abs(sin(3.0 * bearing + 3.0 * spin)) - 0.017, dialRadius - 0.47);
    float works = min(gear, spoke);
    col *= 0.22 + 0.78 * smoothstep(-0.007, 0.014, works);
    col += pigment(0.23) * bell(207.0 * works) * (0.16 + ridge(cos(bearing - t)));
    col = mix(pearlLight(dial / 0.149, 0.45, spin), col, smoothstep(0.144, 0.153, dialRadius));
    col += enamel(dialRadius - 0.15, 0.008, 0.07, spin + bearing);
    vec2 arm = rot(dial, spin);
    float moon = length(arm - vec2(0.38, 0.0));
    col *= smoothstep(0.065, 0.09, moon);
    col += enamel(moon - 0.092, 0.024, 0.53, arm.x * 9.0 - t);
    col += pigment(0.43) * 1.24 * bell(11.0 * moon);

    col *= 0.76;
    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.0), t, 0.198, 8.0) * transmission;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
