#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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
    vec2 windowUV = p;

    // Travel around the shared throat as the lobes open and close.
    p -= vec2(0.072 * sin(2.0 * t), 0.17 + 0.09 * cos(t));
    float throat = length(p);
    float ray = angleOf(p) + 0.31 * sin(t + 2.0 * throat);
    col += pigment(0.42) * bell(4.2 * throat) * (0.24 + 1.36 * ridge(cos(16.0 * ray - 3.0 * t)));

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-8.0 * t / TAU)) / 7.0;
        float gate = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        float u = TAU * z;
        float bank = 0.79 * sin(u + t) + 0.218 * cos(2.0 * t);
        vec2 axis = vec2(cos(u + 0.57 * sin(2.0 * t - u)), sin(u + 0.57 * sin(2.0 * t - u)));
        float lateral = dot(p, axis);
        float projection = 1.0 + 0.31 * lateral * sin(bank);
        float depth = exp(4.3 * z - 1.7) / max(projection, 0.28);
        vec2 hit = p * depth;
        vec2 q = hit + axis * dot(hit, axis) * (1.0 / cos(bank) - 1.0);
        q = rot(q, 0.54 * sin(u + t) + 0.18 * sin(3.0 * t - 1.31 * u));
        gate *= smoothstep(0.28, 0.53, projection);
        float separation = 0.58 + 0.24 * 0.19 + 0.34 * cos(u - 2.0 * t + 1.07 * sin(t + 2.41 * u));
        q.x = abs(q.x) - separation;
        float d = length(q * vec2(1.25, 0.84)) - 0.71;
        d += 0.09 * cos(5.0 * angleOf(q) + t + u);
        float light = 6.0 * angleOf(q) + 3.0 * u + t;
        vec3 glass = enamel(d, 0.049 + 0.027 * 0.18, 0.53 * z + 0.095 * sin(light), light);
        float chase = ridge(cos(light - 2.0 * t));
        glass += (0.12 + 0.57 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * 0.16, 0.52 - 0.24 * z);
        float veins = 0.034 * cos(14.0 * angleOf(q) + 5.0 * t - 2.0 * u);
        glass += 0.52 * neon(d - 0.129 + veins, 0.009, 0.16);
        glass += pigment(0.03) * (0.18 + 0.28 * pulse(26.0 * angleOf(q) + u)) * bell(8.0 * d);
        glass += 0.82 * neon(length(vec2(q.x + separation, q.y)) - 0.043, 0.011, 0.38);
        float scallop = 0.5 + 0.5 * cos(42.0 * angleOf(q) + 4.0 * t);
        float bulb = length(vec2(d - 0.163, 0.11 * sin(light))) - 0.044;
        float gasket = abs(d + 0.148) - 0.036 - 0.043 * scallop;
        float inlay = abs(d - 0.022) - 0.054;
        float flute = max(inlay + 0.011, 0.041 * (0.31 - scallop));
        glass *= 0.61 * (0.06 + 0.94 * smoothstep(-0.029, 0.021, inlay));
        glass += (pigment(0.21) + vec3(0.13)) * bell(162.0 * flute) * (0.11 + chase + 0.19 * 0.16);
        glass += pigment(0.068 + 0.38 * z) * bell(146.0 * inlay) * (0.38 + 0.37 * scallop);
        glass += pigment(-0.1) * bell(106.0 * gasket) * (0.46 + 0.47 * scallop);
        glass += (pigment(0.062) + vec3(0.21)) * bell(93.0 * bulb) * (0.69 + chase);
        float tube = clamp(d / (0.119 + 0.029 * 0.18), -1.0, 1.0);
        float side = sqrt(max(0.0, 1.0 - tube * tube));
        vec3 n = normalize(vec3(normalize(q + vec2(0.000001)) * tube, side));
        vec3 lamp = normalize(vec3(rot(vec2(0.38,0.86), t + bank), 0.43));
        float shine = ridge(dot(n, lamp)) * side;
        float occlusion = 1.0 - smoothstep(0.0, 0.144, abs(d + 0.13));
        glass = glass * (1.0 - 0.46 * occlusion) + (pigment(z + 0.17) + vec3(0.33)) * (shine + 0.194 * side * side);
        float housing = 1.0 - smoothstep(0.085, 0.15, abs(d));
        col *= 1.0 - 0.94 * max(housing, 1.0 - smoothstep(0.0, 0.017, min(bulb, gasket))) * gate;
        col += gate * (1.41 - 1.17 * z) * glass;
    }

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.0), t, 0.417, 8.0) * transmission;

    float breath = vaporAt(windowUV * 3.1 + vec2(cos(t),sin(2.0 * t)));
    col *= 0.39 + 0.74 * breath;
    col += pigment(-0.08) * 0.26 * breath * bell(6.1 * (throat - 0.21));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
