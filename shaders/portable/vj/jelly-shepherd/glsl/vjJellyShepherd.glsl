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
    float veil = p.x + 0.26 * p.y + 0.21 * sin(3.7 * p.y + 2.0 * t);
    float ray = 8.0 * veil + 1.1 * sin(4.5 * veil - t) - 2.0 * t;
    float shaft = ridge(cos(ray)) + 0.49 * ridge(cos(13.0 * veil + 1.76 * sin(4.5 * veil - t) - 3.0 * t + 0.6 * sin(17.0 * veil + t)));
    vec2 dust = p * 5.0 + vec2(0.34 * sin(2.0 * t + p.y), -8.0 * t / TAU);
    vec2 tile = floor(dust);
    vec2 grain = fract(vec2(tile.x, fract(tile.y * 0.125) * 8.0) * vec2(0.1977, 0.1643));
    grain += vec2(dot(grain, grain.yx + vec2(15.19)));
    float scatter = 18.0 * fract((grain.x + grain.y) * grain.y);
    vec2 mote = fract(dust) - vec2(0.5) - 0.26 * sin(vec2(scatter, 2.3 * scatter));
    float sparks = (1.0 - smoothstep(0.08, 0.237, length(mote))) * bell(length(mote) * (17.0 + 10.0 * sin(scatter))) * ridge(cos(4.0 * scatter - 2.0 * t));
    col = pigment(0.847) * (0.125 + 0.14 * shaft) * bell(1.6 * (p.y - 0.76));
    col += pigment(0.054) * (0.16 * bell(1.57 * length(p)) + (0.34 + 0.37 * treble) * sparks);

    // Sun shafts spread from a moving lens on the surface of the water.
    vec2 driftUV = p + vec2(0.21 * sin(t), -0.073 * cos(2.0 * t));
    float depthUV = max(0.15, 1.47 - p.y);
    float beamUV = (p.x - 0.79 + 0.28 * cos(t)) / depthUV;
    float mist = relief(3.7 * driftUV + 0.47 * vec2(cos(t), sin(t)));
    float shaftField = relief(vec2(6.3 * beamUV, 9.87 + 0.89 * sin(t)));
    float lensLight = smoothstep(0.472, 0.97, shaftField + 0.25 * mist) * bell(0.63 * beamUV);
    vec2 surface = vec2(4.1 * beamUV + 0.46 * cos(t), 7.24 / depthUV + 0.57 * sin(2.0 * t));
    float caustics = relief(surface + vec2(mist, shaftField));
    float laceLight = bell(16.4 * (caustics - 0.528));
    vec3 sunlight = mix(pigment(0.771), vec3(0.89, 0.95, 1.0), 0.233);
    col += sunlight * (0.09 + 1.07 * lensLight + 0.4 * mist) * bell(1.23 * depthUV);
    col += sunlight * (0.26 + 1.42 * lensLight) * laceLight * smoothstep(0.31, 1.16, p.y);
    col += pigment(0.847) * (0.26 + lensLight) * bell((mist - 0.58) * 9.2) * bell(1.8 * p.y);

    float reefMask = 1.0;
    // Suspended particles, eroded shelves and backlit coral in receding layers.
    for (int bankIndex = 0; bankIndex < 3; bankIndex++) {
        float z = float(bankIndex);
        float u = p.x + (0.051 + 0.08 * z) * sin(t + z * 0.17);
        float edge = smoothstep(0.31, 1.89, abs(u + 0.15 * cos(z * 5.0)));
        float height = relief(vec2((2.65 + z) * u, 37.1 * z + 8.9));
        float ledge = p.y + 0.23 + z * 0.284 - 0.71 * edge + (0.94 * (0.58 - height));
        vec2 reefUV = vec2(u * (24.0 - 4.0 * z), p.y * 12.0 + 18.7 * z);
        float gritLight = relief(reefUV);
        float outcrop = ledge + 0.157 * (0.51 - gritLight);
        float haze = (0.37 + lensLight * 0.41) / (1.37 + z * z * 2.8);
        float ridgeLight = bell(outcrop * 23.0) * (0.14 + gritLight * gritLight);
        vec3 rocks = pigment(0.847) * (0.19 * gritLight * gritLight + haze);
        rocks += sunlight * (ridgeLight + 0.46 * haze) * (height + lensLight);
        float polyps = smoothstep(0.69, 0.83, grit(reefUV * 3.41)) * ridgeLight;
        rocks += pigment(0.295) * (2.85 + treble) * polyps;
        reefMask *= smoothstep(-0.109, 0.011, outcrop + 0.081 * (2.0 - z));
        col = mix(col, rocks, 1.0 - smoothstep(-0.023, 0.016, outcrop));
    }

    // A nursery of smaller medusae follows different currents up the canyon.
    for (int school = 0; school < 2; school++) {
        float row = float(school);
        vec2 eddy = p * vec2(2.27 - 1.06 * row, 1.52 - 0.71 * row);
        eddy += vec2(0.16 * cos(t + row + p.y), -2.0 * t / TAU);
        vec2 floatID = floor(eddy + vec2(0.5));
        float key = sin(4.71 * floatID.x + 3.14159265 * floatID.y + row);
        float surge = (3.0 + row) * t + 8.4 * key;
        vec2 bud = vec2(cell(eddy.x), cell(eddy.y)) - vec2(0.146 * key, 0.156 * cos(key * 7.0) + 0.05 * sin(surge));
        float size = 0.119 + 0.039 * key + 0.031 * cos(surge);
        vec2 hood = bud / vec2(size, 0.116 - size * 0.221);
        float edgeBud = max(length(hood) - 1.0, -hood.y - 0.11 * cos(7.0 * hood.x));
        float tendril = cell(2.09 * hood.x + 0.66 * sin(24.0 * bud.y + surge + hood.x));
        float fall = (1.0 - smoothstep(0.04, 0.21, -bud.y)) * (1.0 - smoothstep(0.49, 0.77, abs(hood.x))) * smoothstep(0.0, 0.02, -bud.y);
        float dim = reefMask * smoothstep(0.43, 1.29, abs(p.x)) * (0.29 + row * 0.59) * smoothstep(-0.76, -0.14, key);
        col += dim * (sunlight * (0.41 * bell(5.7 * edgeBud) + 0.49 * bell(length(hood) * 2.47)) + pigment(0.15) * (0.58 * bell(3.1 * edgeBud) + 0.67 * fall * bell(7.9 * tendril)));
    }

    // A short power stroke and longer recovery travel from the rim down the arms.
    float stroke = 5.0 * t + 0.48 * sin(5.0 * t);
    float squeeze = pulse(stroke - 0.43);
    vec2 pos = vec2(0.48 * sin(t) - 0.094 * cos(3.0 * t), 0.084 + 0.116 * sin(stroke) + 0.081 * cos(2.0 * t));
    vec2 q = rot(p - pos, -0.26 * cos(t) + 0.123 * sin(3.0 * t));
    float span = 0.755 - 0.25 * squeeze + 0.115 * bass;
    float crest = 0.428 + 0.161 * squeeze;
    float depth = max(0.0, -q.y);
    float drift = depth * (0.19 + 0.19 * mid) * sin(6.2 * depth - 3.0 * t);
    float delay = pulse(stroke - 5.0 * depth - 0.43);
    float reach = 0.755 - 0.25 * delay + 0.115 * bass;
    float hem = 0.047 * cos(7.8 * q.x / span) + 0.027 * cos(20.0 * q.x / span - 4.0 * t);
    vec2 axis = vec2(q.x / span, q.y / crest);
    float r = length(axis);
    float shell = max(r - 1.0, (hem - q.y) * 1.9);
    for (int i = 0; i < 11; i++) {
        float k = float(i) - 5.0;
        float pin = 0.169 * k * reach;
        float along = -q.y + hem;
        float tip = 0.798 + 0.18 * cos(2.4 * k + t) + 0.13 * cos(k + 5.0 * t);
        float twist = sin(11.0 * depth - 5.0 * t + 2.41 * k) + 0.43 * cos(19.0 * depth - 7.0 * t + k);
        float tail = q.x - drift - pin * (1.0 - 0.34 * depth) - depth * (0.13 + 0.11 * mid) * twist;
        float width = 0.002 + (0.011 + 0.006 * cos(k * 3.1)) * (1.0 - smoothstep(0.0, tip, depth));
        float flare = ridge(cos(15.0 * depth - 6.0 * t + k));
        float strandWeight = smoothstep(-0.032, 0.02, along) * (1.0 - smoothstep(tip - 0.23, tip, depth));
        col += neon(tail, width, 0.153 * sin(k * 1.2) - 0.061 * twist) * (0.34 + (1.15 + treble) * flare) * strandWeight;
        float ribbon = tail + 0.026 * sin(47.0 * depth - 4.0 * t + k);
        col += pigment(0.189) * (0.75 + flare) * bell(137.0 * ribbon) * strandWeight * bell(k * 0.86);
    }
    // Pleated oral arms deform behind the transparent bell.
    float frillY = 19.0 * depth - 4.0 * t;
    float frillX = abs(q.x - drift) - 0.119 * reach - 0.071 * sin(frillY * 0.5);
    float foldArm = frillX - (0.012 + 0.071 * depth) * cos(2.0 * frillY + 10.1 * frillX);
    float frillWeight = smoothstep(-0.074, 0.069, -q.y) * (1.0 - smoothstep(0.33, 0.797, depth));
    col += frillWeight * (pigment(0.27) * (0.32 + 1.73 * pulse(frillY)) * bell(foldArm * 27.3) + sunlight * bell(142.0 * (abs(foldArm) - 0.042)));
    float film = 1.0 - smoothstep(-0.041, 0.0, shell);
    float fibre = cell(6.4 * asin(clamp(axis.x / max(0.18, sqrt(max(0.0, 1.0 - axis.y * axis.y))), -1.0, 1.0)) / 3.14159);
    float caustic = ridge(cos(14.0 * r - 4.0 * t + 0.94 * sin(8.0 * axis.x + 2.0 * t)));
    col += film * (pigment(-0.133 + 0.23 * r) * (0.14 + 0.64 * caustic + 0.57 * bell((r - 0.8) * 7.0)) + neon(fibre, 0.042, -0.216) * 0.52);
    // Backlit gonads sit behind a fluted translucent mantle.
    vec2 medusa = vec2(axis.x, axis.y - 0.32);
    float lobe = length(vec2(abs(medusa.x) - 0.157, abs(medusa.y) - 0.115) * vec2(0.96, 1.33));
    float stain = relief(axis * vec2(13.0, 5.8) + vec2(0.23 * cos(t), sin(stroke)));
    float globule = bell(14.0 * (stain - 0.68)) * bell(3.1 * (r - 0.65));
    float fringe = bell(48.0 * (q.y - hem - 0.038)) * ridge(cos(81.0 * axis.x + 4.0 * t));
    col += film * (pigment(0.282) * 1.75 * bell(37.0 * (lobe - 0.101)) + sunlight * (globule + 4.21 * fringe));
    col += film * pigment(-0.095) * bell(34.0 * (r - 0.881 + 0.15 * stain));
    col += enamel(shell, 0.025, 0.11, 13.0 * axis.x + 4.0 * t);
    col += pigment(0.21) * (0.85 + squeeze) * bell(4.9 * length(axis - vec2(0.0, 0.26)));
    col += vec3(0.81 * bell(8.7 * length(axis - vec2(-0.29, 0.78))));

    // Close sea fans sway across the drifting edge of the reef.
    float fanUV = p.x + 0.33 * sin(t) + 0.089 * sin(p.y * 6.6 - 2.0 * t);
    float fanEdge = smoothstep(0.81, 1.86, abs(p.x));
    for (int fanIndex = 0; fanIndex < 2; fanIndex++) {
        float zFan = float(fanIndex);
        float fanGrid = fanUV * (4.16 + zFan * 3.1) + 0.08 * sin(5.0 * p.y + 3.0 * t + zFan * 3.2);
        float fanSeed = sin(29.83 * floor(fanGrid + 0.5) + 3.14 * zFan);
        float fanHeight = (p.y + 1.18) / (0.27 + fanEdge * (0.72 + 0.36 * fanSeed) + 0.124 * fanSeed + 0.094 * zFan);
        float fanStem = abs(cell(fanGrid));
        float blade = cell(fanHeight * 10.3 - fanStem * 0.87 + 0.117 * sin(fanSeed + t * 3.0));
        float twig = min(fanStem - 0.043, max(abs(blade) - 0.119, fanStem - 0.346 * (1.0 - fanHeight * fanHeight)));
        float fanCover = (1.0 - smoothstep(-0.035, 0.044, twig)) * (1.0 - smoothstep(0.86, 1.013, fanHeight));
        vec3 fanColor = pigment(0.771) * (0.088 + 0.074 * zFan) * (0.24 + fanStem + 0.4 * blade);
        fanColor += pigment(0.295) * (1.47 + treble) * bell(51.0 * (fanHeight - 0.903)) * bell(7.0 * fanStem);
        col = mix(col, fanColor, fanCover);
    }

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
