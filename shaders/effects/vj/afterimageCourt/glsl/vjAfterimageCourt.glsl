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

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // A staggered stair runs along the walls. Paired ghost edges trail each landing.
    float advance = (14.0 * t + 1.54 * sin(3.0 * t)) / TAU;
    vec2 pivot = vec2(0.074 * sin(2.0 * t), 0.092 + 0.06 * cos(t));
    vec2 eye = p - pivot;
    float lamp = bell(6.1 * eye.x) * bell(8.7 * eye.y);
    col = pigment(0.345) * (0.062 + 0.51 * lamp);
    col += (pigment(0.194) + vec3(0.13)) * bell(31.0 * eye.x) * bell(6.2 * eye.y);
    // Project a staggered bank of inset galleries down the sides of the shaft.
    vec2 shaft = rot(eye, 0.09 * sin(2.0 * t));
    float distanceToSide = max(0.051, max(abs(shaft.x), 1.55 * abs(shaft.y)));
    float along = mix(shaft.x, shaft.y, step(1.55 * abs(shaft.y), abs(shaft.x))) / distanceToSide;
    vec2 stories = vec2(along * 12.6, -log(distanceToSide) * 5.93 + advance);
    stories.x += 0.5 * (floor(stories.y) - 2.0 * floor(0.5 * stories.y));
    vec2 panels = abs(fract(stories) - vec2(0.5));
    float lampId = seedAt(floor(stories) + vec2(0.0, 0.0 - 14.0 * floor(floor(stories.y) / 14.0)));
    float wall = max(panels.x, panels.y * 0.92);
    float gleam = bell(6.0 * (along - 0.59 * sin(2.0 * t)));
    col += pigment(0.362) * (0.024 + 0.23 * bell(22.0 * (wall - 0.424))) * (0.4 + gleam);
    col += pigment(-0.031) * smoothstep(0.59, 0.99, lampId) * (1.0 - smoothstep(0.17, 0.37, wall)) * (0.52 + 0.24 + gleam);
    for (int i = 0; i < 7; i++) {
        float z = (6.0 - float(i) + fract(-advance)) / 7.0;
        float gate = smoothstep(0.0, 0.133, z) * (1.0 - smoothstep(0.792, 1.0, z));
        float hinge = cos(0.5 * TAU * (7.0 * z + advance));
        float turn = 0.23 * sin(2.0 * t + 4.0 * z) + (0.63 + 0.6 * 0.24) * z;
        vec2 stair = vec2(0.33 * sin(3.0 * t - 8.0 * z), 0.19 * cos(2.0 * t + 7.0 * z));
        vec2 view = rot(eye,turn);
        vec2 tilt = vec2(0.36 * sin(1.03 + t + z * 5.4),0.17 * cos(2.0 * t - z * 4.8));
        float denom = max(0.48,1.0 + dot(tilt,view));
        vec2 q = view * exp(4.52 * z - 1.51) / denom - stair;
        vec2 rear = q + (view + tilt) * 0.246 / denom;
        float rise = 0.5 + 0.5 * sin(3.0 * t - 12.0 * z + 1.17 * sin(t + 7.1 * z));
        vec2 size = vec2(1.02 + 0.119 * hinge + 0.13 * rise, 0.618 + 0.095 * rise + 0.096 * 0.18);
        float d = box(q, size) - 0.021;
        float lit = 3.4 * q.x + 3.0 * q.y - 3.0 * t;
        float tint = 0.254 + 0.19 * hinge;
        float chase = ridge(cos(lit));
        float band = 1.0 - smoothstep(0.044, 0.066, abs(d));
        vec3 frame = pigment(tint) * band * (0.31 + 0.52 * chase);
        frame += enamel(d + 0.046, 0.014, tint, lit);
        float endD = box(rear,size) - 0.021;
        float bound = max(min(d,endD) - 0.058,-max(d,endD) - 0.058);
        float depth = clamp((abs(d) - 0.058) / max(abs(endD - d),0.00001),0.0,1.0);
        vec2 hit = mix(q,rear,depth);
        float alongRail = mix(hit.x,hit.y,step(abs(hit.y) - size.y,abs(hit.x) - size.x));
        float flutes = bell(14.6 * cell(5.2 * alongRail));
        float lampRail = bell(24.0 * (depth - 0.73));
        float inside = 1.0 - smoothstep(-0.004,0.006,bound);
        vec3 reveal = pigment(tint + 0.185) * (0.087 + 0.29 * flutes + 0.43 * chase) * (1.0 - depth * 0.73);
        reveal += pigment(tint - 0.13) * lampRail * (0.89 + 1.61 * chase);
        frame += reveal * inside * (1.0 - band);
        float trail = endD - 0.071;
        frame += neon(trail, 0.009, tint + 0.24) * (0.23 + 0.47 * chase);
        frame += neon(d - 0.04, 0.006, 0.181) * (0.34 + chase);
        vec2 joint = rot(abs(q) - size, 0.48 * hinge * sin(3.0 * t + 6.0 * z));
        float clasp = box(joint, vec2(0.098, 0.068)) - 0.018;
        frame *= smoothstep(-0.022, 0.0, clasp);
        frame += enamel(clasp, 0.023, 0.54, lit) * 0.71;
        frame += neon(box(joint, vec2(0.044, 0.012)), 0.007, 0.163) * (0.52 + 0.75 * 0.16);
        float tread = box(vec2(cell(q.x * 6.0) / 6.0, abs(q.y) - size.y - 0.124), vec2(0.036, 0.014 + 0.044 * rise));
        frame += neon(tread, 0.008, 0.141) * (1.0 - smoothstep(0.74, 0.91, abs(q.x))) * (0.35 + 0.16);
        vec2 sleeve = abs(q) - size;
        float ledge = max(abs(sleeve.x - 0.112) - 0.044, abs(q.y) - 0.46);
        float louver = cos(49.0 * q.y - 3.0 * t * hinge - 1.62 * sin(t - 13.0 * z));
        float cut = max(ledge, 0.049 * louver);
        frame += pigment(tint) * (0.14 + 0.57 * chase) * (1.0 - smoothstep(-0.003, 0.008, cut));
        frame += neon(cut, 0.005, tint - 0.137) * (0.17 + 0.32 * chase);
        float etching = ridge(cos(62.0 * q.y + 61.0 * q.x));
        frame += pigment(0.237) * etching * 0.35 * band;
        float mask = max(inside,1.0 - smoothstep(0.063, 0.122, min(abs(d), clasp)));
        col *= 1.0 - gate * mask * 0.975;
        col += gate * (1.19 - z) * frame;
        if (z < 0.76) {
            // Keep the same glint on each passing layer when the stack recycles.
            float layerNo = floor(fract((7.0 * z + advance + 0.25) / 14.0) * 14.0);
            vec2 dustGrid = q * 5.6 + 0.18 * vec2(cos(t + layerNo), sin(2.0 * t - layerNo));
            vec3 tileSeed = vec3(floor(dustGrid), layerNo);
            vec3 flicker = fract(tileSeed * vec3(0.195, 0.287, 0.417) + vec3(0.359, 0.73, 0.26));
            flicker = fract((flicker.xxy + flicker.yzz) * (flicker.zyx + vec3(8.17, 5.9, 12.4)));
            vec2 speck = fract(dustGrid) - vec2(0.18) - 0.64 * flicker.xy;
            float radiusDust = 0.038 * (0.43 + 0.86 * flicker.z);
            float blur = length(fwidth(dustGrid)) * 0.48 + 0.027 * bell(9.0 * (z - 0.13));
            float profile = (max(abs(speck.x), abs(speck.y))) / (radiusDust + blur);
            float coverDust = (1.0 - smoothstep(0.43, 1.25, profile)) * radiusDust / (radiusDust + blur);
            float twinkle = smoothstep(0.62, 0.969, flicker.z) * (0.32 + 0.68 * ridge(cos(3.0 * t + 8.0 * flicker.x)));
            col += (pigment(0.165) + vec3(0.39)) * gate * coverDust * twinkle * (0.65 + 0.16) * (1.0 - smoothstep(0.46, 0.76, z));
        }
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
