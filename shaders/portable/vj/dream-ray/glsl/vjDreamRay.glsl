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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

    // Refracted light and suspended motes pass behind the silhouette.
    float veil = p.x - 0.46 * p.y + 0.21 * sin(3.7 * p.y + 2.0 * t);
    float ray = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    float shaft = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    vec2 dust = p * 3.0 + vec2(0.34 * sin(2.0 * t + p.y), 8.0 * t / TAU);
    vec2 tile = floor(dust);
    vec2 grain = fract(vec2(tile.x, fract(tile.y * 0.125) * 8.0) * vec2(0.1977, 0.1643));
    grain += vec2(dot(grain, grain.yx + vec2(15.19)));
    float scatter = 18.0 * fract((grain.x + grain.y) * grain.y);
    vec2 mote = fract(dust) - vec2(0.5) - 0.26 * sin(vec2(scatter, 2.3 * scatter));
    float sparks = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.043) * (0.168 + 0.14 * shaft) * bell(1.6 * (p.y - 0.76));
    col += pigment(0.24) * (0.16 * bell(1.57 * length(p)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    vec2 driftUV = p + vec2(0.21 * sin(t), -0.073 * cos(2.0 * t));
    float depthUV = max(0.15, 1.47 - p.y);
    float beamUV = (p.x - 0.36 + 0.28 * cos(t)) / depthUV;
    float mist = relief(3.7 * driftUV + 0.47 * vec2(cos(t), sin(t)));
    float shaftField = relief(vec2(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    float lensLight = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    vec2 surface = vec2(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    float caustics = relief(surface + vec2(mist, shaftField));
    float laceLight = bell(16.4 * (caustics - 0.528));
    vec3 sunlight = mix(pigment(0.215), vec3(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, p.y);
    col += pigment(0.043) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * p.y);

    // View from above. Project travelling sand ripples through the refracted light.
    vec2 bottom = vec2(p.x + 0.21 * cos(t), p.y);
    float trench = length(vec2(bottom.x + 0.46 * sin(3.01 * bottom.y - t), 0.46 * bottom.y));
    float swell = 8.1 * bottom.y + 2.0 * sin(1.73 * bottom.x + t) + 4.0 * t;
    vec2 sandUV = vec2(cos(swell), sin(swell)) + vec2(bottom.x * 2.16, 0.34 * sin(3.77 * p.x));
    float gritSand = relief(sandUV);
    float sand = bell(2.87 * (p.y + 0.633 - 0.21 * mist));
    float furrows = smoothstep(-0.77, 0.63, sin(4.0 * swell + 3.24 * gritSand + 2.78 * bottom.x));
    float web = bell(16.7 * (relief(bottom * 4.83 + sandUV * 0.41) - 0.57));
    vec3 dunes = mix(pigment(0.132), pigment(0.038), furrows * 0.77) * (0.171 + 0.79 * gritSand);
    dunes += sunlight * (0.79 * web + 0.47 * lensLight + 0.36 * laceLight) * (0.33 + 0.84 * furrows);
    col = mix(col, dunes, smoothstep(-0.17, 0.72, -p.y) * (0.47 + 0.43 * sand));
    float bank = smoothstep(0.91, 1.61, trench + gritSand * 0.47 - 0.73 * p.y);
    col *= 1.0 - 0.44 * bank;

    // A shoal of silversides crosses the sunbeams behind the ray.
    for (int shoal = 0; shoal < 2; shoal++) {
        float layer = float(shoal);
        float course = p.x * (2.61 + 0.87 * layer) - 9.0 * t / TAU + layer;
        float phaseFish = floor(course + 0.5) * 4.0 * TAU / 9.0;
        float schoolY = p.y - 0.41 - 0.27 * sin(2.11 * p.x - 2.0 * t + 0.47 * layer);
        float spacing = 0.19 * cos(phaseFish * 2.0) + 0.071 * layer;
        vec2 fish = vec2(cell(course), 4.61 * (schoolY - spacing) + 0.17 * sin(phaseFish + 3.0 * t));
        fish = rot(fish, 0.27 * sin(phaseFish + 5.0 * t));
        float finY = fish.y + 0.31 * fish.x * cos(phaseFish + 11.0 * t);
        float fishBody = length(fish * vec2(0.49, 1.21)) - 0.109;
        float fork = max(abs(finY) + 0.91 * (fish.x + 0.14), -fish.x - 0.286);
        float fishD = min(fishBody, fork);
        float band = 0.076 + ridge(cos(3.0 * t + 1.67 * p.x + phaseFish));
        vec3 scales = pigment(0.064) * 0.14 + sunlight * (0.23 + 0.91 * band) * bell(14.13 * (fish.y - 0.041));
        col = mix(col, scales, (1.0 - smoothstep(-0.026, 0.023, fishD)) * (0.61 + 0.19 * layer));
    }

    // A travelling bend propagates from the shoulder out to each wing tip.
    float stroke = 4.0 * t + 0.31 * sin(2.0 * t);
    vec2 rayPos = vec2(0.26 * sin(t), 0.081 + 0.097 * cos(stroke) + 0.096 * sin(2.0 * t));
    vec2 uv = rot(p - rayPos, -0.13 * cos(t) + 0.084 * sin(3.0 * t));
    vec2 q = vec2(abs(uv.x), uv.y);
    float x = q.x / (0.896 + 0.116 * sin(stroke - 0.8));
    float fin = stroke - 2.81 * x - 0.41 * mid;
    float flight = (0.27 + 0.057 * mid) * x * sin(fin);
    float dy = q.y - flight - 0.21 * cos(3.1 * x) + 0.21;
    float down = -q.y - 0.17;
    float tail = uv.x - 0.26 * down * sin(5.8 * down - stroke) - 0.081 * down * cos(2.0 * t);
    col += neon(tail, 0.003 + 0.018 * bell(3.0 * down), 0.16) * smoothstep(-0.026, 0.04, down) * (1.0 - smoothstep(0.67, 1.03, down));
    float chord = 0.353 - 0.222 * x + 0.058 * bass + 0.023 * cos(8.0 * x);
    float shell = max(abs(dy) - chord, x - 1.469 + 0.86 * abs(dy));
    float inside = 1.0 - smoothstep(-0.016, 0.0, shell);
    float penumbra = max(abs(dy + 0.251 + 0.041 * sin(fin)) - chord, x - 1.47);
    col *= 0.31 + 0.69 * smoothstep(-0.17, 0.19, penumbra);
    float ribs = cell(6.1 * x + 3.42 * dy + 0.52 * cos(6.0 * dy + 2.8 * x));
    float gill = cell(10.3 * dy + 1.88 * x);
    float shine = ridge(cos(6.0 * x - stroke + 2.8 * dy));
    vec3 skin = pigment(0.14 * cos(fin) + 0.074 * sin(9.0 * dy)) * (0.162 + 0.77 * shine + 0.119 * pulse(66.0 * x + 19.0 * dy));
    skin += neon(ribs, 0.031, 0.13) * (0.23 + 0.51 * treble) * smoothstep(0.35, 0.86, x);
    skin += pigment(-0.071) * bell(15.0 * gill) * bell(5.7 * (x - 0.33));
    // The patterned skin stretches around the shoulders as the fins flex.
    vec2 hideUV = vec2(x, dy / max(0.083, chord));
    float hide = relief(hideUV * vec2(14.0, 5.1));
    float flecks = smoothstep(0.581, 0.81, hide);
    float dorsal = bell(6.6 * (x - 0.3 + 0.26 * dy)) + bell(7.7 * (hideUV.y - 0.62));
    float chevron = cell(7.3 * dy - 3.69 * x + hide * 0.21);
    skin *= (0.38 + 0.69 * hide) * (0.62 + 0.64 * dorsal);
    skin += sunlight * (1.51 * flecks + 0.37 * bell(18.0 * chevron)) * (0.44 + dorsal);
    skin += pigment(0.55) * ridge(cos(10.1 * x - 4.0 * t + 3.1 * dy)) * bell(16.3 * (hideUV.y - 0.784));
    float rayEdge = dy / max(0.082, chord);
    float stipple = bell(22.37 * (hide - 0.621)) * bell(4.1 * (rayEdge + 0.63));
    float dots = cell(10.8 * x + 0.17 * sin(7.01 * rayEdge));
    float ocelli = length(vec2(dots, 1.49 * (rayEdge - 0.53)));
    skin += sunlight * (0.68 * stipple + 1.11 * bell(8.19 * (ocelli - 0.186))) * smoothstep(0.27, 0.43, x);
    skin += pigment(0.36) * bell(17.6 * (rayEdge + 0.79)) * (0.33 + shine);
    skin += pigment(0.149) * (0.16 + 0.59 * web) * (0.31 + 0.74 * hide);
    col = mix(col, skin, inside);
    col += enamel(shell, 0.013, 0.061, fin + 13.0 * x) + sunlight * 0.47 * bell(121.47 * shell);
    float nose = segment(vec2(q.x + 0.43 * q.y * q.y, q.y), vec2(0.226, 0.177), vec2(0.201, 0.465 + 0.04 * sin(stroke)));
    col += enamel(nose, 0.021, 0.05, 3.0 * t + q.y);
    vec2 lens = vec2(x - 0.247, dy - 0.073);
    float iris = length(lens);
    col *= smoothstep(0.055, 0.071, iris);
    col += neon(iris - 0.061, 0.007, 0.52) + vec3(2.0 * bell(108.0 * length(lens - vec2(0.012, 0.021))));

    // Close sea fans sway across the drifting edge of the reef.
    float fanUV = p.x + 0.33 * sin(t) + 0.089 * sin(p.y * 6.6 - 2.0 * t);
    float fanEdge = smoothstep(0.81, 1.86, abs(p.x));
    for (int fanIndex = 0; fanIndex < 2; fanIndex++) {
        float zFan = float(fanIndex);
        float fanGrid = fanUV * (4.16 + zFan * 3.1) + 0.08 * sin(5.0 * p.y + 3.0 * t + zFan * 3.2);
        float fanSeed = sin(29.83 * floor(fanGrid + 0.5) + 3.14 * zFan);
        float fanHeight = (p.y + 1.18) / (0.27 + fanEdge * (0.72 + 0.36 * fanSeed) + 0.124 * fanSeed + 0.094 * zFan);
        float fanStem = abs(cell(fanGrid));
        float blade = cell(fanHeight * 5.8 - fanStem * 0.87 + 0.117 * sin(fanSeed + t * 3.0));
        float twig = min(fanStem - 0.043, max(abs(blade) - 0.119, fanStem - 0.346 * (1.0 - fanHeight * fanHeight)));
        float fanCover = (1.0 - smoothstep(-0.035, 0.044, twig)) * (1.0 - smoothstep(0.86, 1.013, fanHeight));
        vec3 fanColor = pigment(0.215) * (0.088 + 0.074 * zFan) * (0.24 + fanStem + 0.4 * blade);
        fanColor += pigment(0.133) * (1.47 + treble) * bell(51.0 * (fanHeight - 0.903)) * bell(7.0 * fanStem);
        col = mix(col, fanColor, fanCover * (1.0 - 0.76 * inside));
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
