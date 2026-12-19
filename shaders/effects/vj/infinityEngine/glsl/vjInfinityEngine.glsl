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

    // The two foci trade the camera as the lemniscate pinches in two.
    p -= vec2(0.19 * sin(t), 0.089 * sin(2.0 * t));
    p = rot(p, 0.21 * cos(3.0 * t));
    p *= 0.82 + 0.16 * sin(2.0 * t);

    // Recycle one layer at a time. Both ends of its orbit fade to zero.
    for (int i = 0; i < 6; i++) {
        float z = (5.0 - float(i) + fract(-7.0 * t / TAU)) / 6.0;
        float gate = smoothstep(0.0, 0.16, z) * (1.0 - smoothstep(0.76, 1.0, z));
        float u = TAU * z;
        float bank = 0.69 * sin(u + t + 0.67 * cos(3.0 * u - 2.0 * t)) + 0.218 * cos(2.0 * t);
        vec2 axis = vec2(cos(u + 0.61 * sin(t)), sin(u + 0.61 * sin(t)));
        float lateral = dot(p, axis);
        float projection = 1.0 + 0.31 * lateral * sin(bank);
        float depth = exp(4.3 * z - 1.7) / max(projection, 0.28);
        vec2 hit = p * depth;
        vec2 q = hit + axis * dot(hit, axis) * (1.0 / cos(bank) - 1.0);
        q = rot(q, 0.89 * sin(2.0 * t - u) + 0.34 * 0.24 * sin(2.0 * u));
        gate *= smoothstep(0.28, 0.53, projection);
        q.y *= 1.42;
        float d = length(vec2(q.x * q.x - q.y * q.y - 0.56 - 0.27 * sin(u + 3.0 * t + 1.03 * cos(3.0 * u - t)), 2.0 * q.x * q.y)) - 0.648 - 0.052 * cos(u + t);
        d /= max(0.64, 2.0 * length(q));
        float light = 4.0 * q.x + 3.0 * q.y + 2.0 * u - 4.0 * t;
        vec3 glass = enamel(d, 0.041 + 0.039 * 0.18, 0.52 * z + 0.083 * sin(light), light);
        float chase = ridge(cos(light - 2.0 * t));
        glass += (0.12 + 0.57 * chase) * neon(abs(d) - 0.082, 0.006 + 0.008 * 0.16, -0.03 - 0.13 * z);
        float returnPath = d + 0.098 + 0.024 * sin(5.0 * q.x - light);
        glass += (0.2 + 1.4 * ridge(cos(12.0 * q.x - 8.0 * t + q.y * 5.0))) * neon(returnPath, 0.011, 0.26 + 0.14 * smoothstep(-0.19, 0.19, q.y));
        glass += pigment(0.22 + 0.12 * sin(q.x)) * 0.65 * bell(d * 13.0);
        vec2 bearing = vec2(abs(q.x) - 0.721, q.y);
        float teeth = 0.5 + 0.5 * cos(31.0 * atan(bearing.y, bearing.x + 0.00001) + 5.0 * t);
        float stanchion = max(abs(d - 0.167) - 0.057, 0.137 * (0.42 - teeth));
        float flange = abs(d + 0.182) - 0.033;
        float belt = abs(d - 0.021) - 0.052;
        float link = max(belt, 0.15 * (0.56 - teeth));
        glass *= (0.48 + 0.33 * teeth) * smoothstep(-0.02, 0.033, belt);
        glass += pigment(0.087 + 0.19 * z) * bell(194.0 * link) * (0.59 + 1.42 * chase);
        glass += (pigment(0.23) + vec3(0.23)) * bell(73.0 * (belt - 0.047)) * (0.19 + chase) * teeth;
        glass += pigment(0.273) * bell(89.0 * stanchion) * (0.45 + 0.96 * chase);
        glass += pigment(-0.057) * bell(86.0 * flange) * (0.52 + teeth);
        float tube = clamp(d / (0.119 + 0.029 * 0.18), -1.0, 1.0);
        float side = sqrt(max(0.0, 1.0 - tube * tube));
        vec3 n = normalize(vec3(normalize(q + vec2(0.000001)) * tube, side));
        vec3 lamp = normalize(vec3(rot(vec2(0.38,0.86), t + bank), 0.43));
        float shine = ridge(dot(n, lamp)) * side;
        float occlusion = 1.0 - smoothstep(0.0, 0.144, abs(d + 0.13));
        glass = glass * (1.0 - 0.46 * occlusion) + (pigment(z + 0.17) + vec3(0.33)) * (shine + 0.194 * side * side);
        float housing = 1.0 - smoothstep(0.095, 0.13, abs(d));
        col *= 1.0 - 0.94 * max(housing, 1.0 - smoothstep(0.0, 0.02, min(stanchion, flange))) * gate;
        col += gate * (1.18 - 1.04 * z) * glass;
    }

    float transmission = bell(4.5 * dot(col, vec3(0.28, 0.55, 0.17)));
    col += gallery(rot(windowUV, 0.35), t, 0.49, 5.0) * transmission;

    vec2 flux = windowUV * 4.01 + vec2(sin(t),cos(2.0 * t));
    float filings = vaporAt(flux);
    float iron = ridge(cos(51.0 * filings + 4.0 * t + 17.0 * windowUV.y));
    col *= 0.52 + 0.69 * filings;
    col += pigment(0.32) * iron * transmission * 0.066;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
