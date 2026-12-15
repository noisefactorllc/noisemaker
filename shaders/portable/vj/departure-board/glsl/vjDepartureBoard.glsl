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

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
}

// Smooth lattice field. Integer corner products stay inside exact float range.
float grit(vec2 p) {
    vec2 base = floor(p);
    vec2 f = fract(p);
    f = f * f * (vec2(3.0) - 2.0 * f);
    vec4 u = vec4(base.x) + vec4(0.0, 1.0, 0.0, 1.0);
    vec4 v = vec4(base.y) + vec4(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    vec4 z = (u + vec4(57.0)) * (v + vec4(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

float relief(vec2 p) {
    vec2 q = vec2(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 moon = p - vec2(0.359 * sin(2.0 * t), 0.259 + 0.094 * sin(3.0 * t));
    float r = length(moon);
    float radius = 0.27 + 0.066 * bass;
    float a = angleOf(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(4.6 * windPos.x + 0.76 * windPos.y, 2.1 * windPos.y + 0.6 * sin(5.08 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.76 * sin(t), 0.6 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.51);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.094), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.657), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // The concourse roof and distant departure gantries move in parallax.
    vec2 concourse = vec2(p.x - 0.246 * sin(t), p.y - 0.117);
    float span = abs(concourse.x);
    for (int bay = 0; bay < 3; bay++) {
        float rank = float(bay);
        float xBay = span / (0.743 + 0.4 * rank) - 1.0;
        float support = abs(xBay + 0.223 * concourse.y) - 0.031;
        float roof = concourse.y - 0.093 * rank - 0.329 + 0.208 * span;
        float wall = min(support, abs(roof) - 0.04);
        float brace = abs(xBay + 0.751 * roof - 0.041) - 0.019;
        float girder = min(wall, max(brace, abs(roof) - 0.137));
        float steel = grit(vec2(19.41 * xBay, 26.1 * roof));
        float strip = ridge(cos(32.71 * concourse.x - 4.0 * t + rank));
        vec3 metal = coldSky * (0.071 + 0.33 * steel) / (0.51 + rank);
        metal += sunlit * (0.32 + strip * 2.97) * bell(94.0 * (roof + 0.031));
        metal += coldSky * (0.77 + 0.49 * steel) * bell(138.31 * girder);
        col = mix(col, metal, 1.0 - smoothstep(-0.008, 0.006, girder));
    }
    // A wave train folds around the central glass and is refracted inside it.
    float b = radius + 0.038 * cos(5.0 * t);
    float lens = 1.0 - smoothstep(-0.009, 0.0, r - b);
    vec2 displaced = moon * (1.0 - 0.61 * bell(3.1 * (r - b)));
    displaced = mix(displaced, rot(moon, 2.0 * t + 4.0 * r) * 1.274, lens);
    float slot = floor(22.0 * displaced.x + 0.5);
    float y = 0.101 * sin(0.271 * slot - 6.0 * t) + 0.084 * cos(0.157 * slot + 4.0 * t);
    float drive = pulse(0.32 * slot - 5.0 * t + 1.49 * sin(0.64 * slot + 3.0 * t));
    float height = 0.068 + (0.278 + 0.226 * mid) * drive;
    float d = box(vec2(cell(displaced.x * 22.0) / 22.0, displaced.y - y), vec2(0.012, height));
    float tint = 0.181 * sin(0.118 * slot + 2.0 * t) + 0.36 * lens;
    float bands = cell((displaced.y - y) * 24.0 - 3.0 * t / TAU);
    col += pigment(tint) * (0.48 + 1.29 * pulse(bands * TAU)) * (1.0 - smoothstep(-0.005, 0.002, d));
    col += neon(d, 0.003 + treble * 0.003, tint);
    col *= 0.261 + 0.739 * smoothstep(b - 0.04, b + 0.047, r);
    col += pigment(0.193) * (0.61 + 0.8 * bass) * bell(12.0 * r);
    col += enamel(r - b, 0.024, 0.49, 5.0 * t + 4.0 * a);
    float glass = sqrt(max(0.0, 1.0 - r * r / (b * b)));
    float glint = 0.81 * bell(35.1 * (r - b + 0.066)) * ridge(cos(a - 2.14 + 0.44 * cos(2.0 * t)));
    col += (coldSky * 0.31 * glass + vec3(1.71 * glint)) * lens;
    float h = -p.y - 0.243 + 0.142 * bass;
    float z = 1.0 / (0.097 + max(0.0, h));
    float x = p.x * z + 0.36 * sin(3.0 * t);
    float groove = cell(0.92 * z + 7.0 * t / TAU);
    vec3 road = neon(groove, 0.013 + 0.023 * treble, 0.22) * (0.3 + pulse(6.0 * x + 5.0 * t));
    road += neon(abs(x) - 1.32, 0.032, 0.492);
    road += pigment(tint) * bell(6.31 * h) * (0.23 + 0.63 * drive);
    road += neon(abs(x) - 0.69, 0.016, 0.12) * (0.53 + 2.0 * ridge(cos(z * 3.6 + 8.0 * t)));
    float deck = relief(vec2(8.3 * x, 26.81 * z + 1.61 * cos(2.0 * t)));
    float tile = min(abs(cell(0.86 * z + 6.0 * t / TAU)), abs(cell(1.62 * x)));
    float lamp = bell(24.11 * (abs(x) - 1.81)) * bell(7.3 * groove);
    road += coldSky * (0.051 + 0.26 * deck) * (0.33 + 1.11 * drive);
    road += sunlit * (0.139 * bell(13.0 * tile) + 3.71 * lamp) * (0.31 + deck);
    road += pigment(tint) * (0.16 + 0.53 * deck) * bell(4.1 * h) * pulse(67.3 * p.x + 1.18 * deck);
    col = mix(col, road, smoothstep(-0.003, 0.015, h));
    col += pigment(0.114) * 0.32 * bell(h * 25.0);
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
