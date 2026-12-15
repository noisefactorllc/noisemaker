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
    vec2 moon = p - vec2(0.686 * sin(2.0 * t), 0.056 + 0.147 * cos(3.0 * t));
    float r = length(moon);
    float radius = 0.36 + 0.066 * bass;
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
    vec2 stratus = vec2(1.26 * windPos.x + 0.23 * windPos.y, 11.3 * windPos.y + 0.16 * sin(6.3 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.23 * sin(t), 0.16 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.121), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.417), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    float spoke = cell(a * 21.0 / TAU + 0.42 * mid + 4.0 * t / TAU + 0.075 * sin(3.0 * t + 3.0 * a));
    float edge = abs(spoke) - 0.154 * treble;
    float fan = bell(edge * 11.0) * (0.27 + 0.96 * pulse(5.0 * a - 4.0 * t)) * (0.39 + 1.54 * pulse(2.0 * a + t));
    float haze = 0.149 * cos(5.3 * p.x - 11.0 * p.y + 2.0 * t) + 0.091 * sin(7.5 * p.x + 19.0 * p.y + 5.0 * t);
    col += pigment(0.248 - 0.168 * r + 0.061 * sin(4.0 * a)) * (fan * (0.61 + wisps) + 0.314 + haze) * bell(r * 1.21);
    col += vec3(2.71 * bell(6.9 * r));
    col += neon(r - radius * 0.36, 0.005, 0.29);
    col += pigment(0.43) * bell(27.0 * moon.y) * bell(1.84 * moon.x);
    float flare = length(p + 0.75 * moon) - 0.18;
    col += pigment(0.87) * bell(49.0 * flare) * 0.207;
    col += sunlit * (0.47 + 1.37 * lightReach) * (0.18 + threadLight) * thinAir;
    col += vec3(0.43 * bell(46.2 * moon.y) * bell(0.91 * moon.x));

    // Progressively faster ridges pass in front of one another.
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float x = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        vec2 torus = vec2(cos(x), sin(x));
        vec2 rockPos = (2.21 + 0.32 * k) * torus + vec2(13.73 * k, 7.31 * k);
        float slope = relief(rockPos) - 0.564;
        float chips = grit(rockPos * 11.67);
        float bluff = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        float hill = (0.39 + 0.103 * bass) * slope + 0.127 * bluff + (chips - 0.5) * 0.034;
        float d = p.y + 0.232 + k * 0.218 - hill;
        vec2 faceUV = rockPos * 3.07 + vec2(5.3, -11.4) * p.y;
        float rock = relief(faceUV);
        float facetsLit = grit(rockPos * 19.07 + vec2(p.y * 27.4));
        float facet = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        float density = 1.0 / (1.0 + k * k * 0.81);
        float slopeFacing = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        float litRock = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        vec3 crust = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Suspended railways, thin viaducts and amber windows across the lower valleys.
        float rail = p.y + 0.141 + 0.192 * k + 0.083 * cos(x);
        float pillar = abs(fract(x * 8.0 / TAU + 0.5) - 0.5);
        float spanRail = max(pillar - 0.034 - 0.072 * bell(26.0 * rail), rail);
        float bridge = min(spanRail, abs(rail) - 0.012);
        float train = ridge(cos(12.0 * x - 7.0 * t + k)) * bell(100.0 * (rail - 0.019));
        col = mix(col, crust * 0.69, 1.0 - smoothstep(-0.006, 0.003, bridge));
        col += sunlit * (2.1 * train + 0.51 * bell(162.0 * rail)) * pulse(x + 4.17 * k);
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }
    // The express curves across a stone viaduct on the near slope.
    float dust = relief(vec2(5.79 * p.x + 0.61 * cos(t), 14.27 * p.y + 0.21 * sin(t)));
    float bridgeX = p.x + 0.43 * cos(t);
    float deckY = p.y + 0.664 + 0.136 * sin(2.21 * bridgeX);
    float bay = cell(1.92 * bridgeX);
    float masonry = length(vec2(bay, 2.91 * max(deckY + 0.249, 0.0))) - 0.423;
    float wall = min(max(-masonry, deckY + 0.057), abs(deckY) - 0.061);
    float bricks = min(abs(cell(18.11 * deckY)), abs(cell(14.91 * bridgeX + 0.47 * floor(18.11 * deckY))));
    vec3 pier = coldSky * (0.034 + 0.107 * dust) * (0.67 + 0.37 * smoothstep(0.007, 0.084, bricks));
    pier += sunlit * (0.17 + 0.48 * dust) * bell(119.19 * wall);
    float stone = relief(vec2(31.7 * bridgeX, 26.19 * p.y));
    float rib = max(abs(masonry - 0.036) - 0.024, deckY + 0.089);
    float bridgeEdge = max(abs(deckY + 0.033) - 0.009, abs(bay) - 0.437);
    pier += coldSky * stone * (0.19 + 0.731 * bell(57.17 * rib)) * (0.33 + 0.49 * smoothstep(0.013, 0.129, bricks));
    pier += sunlit * (0.28 + 0.33 * stone) * (bell(141.9 * bridgeEdge) + 0.43 * bell(163.2 * (deckY - 0.051)));
    col = mix(col, pier, 1.0 - smoothstep(-0.009, 0.006, wall));
    float express = 4.51 * cell(bridgeX / 4.51 - 2.0 * t / TAU);
    float trainY = deckY - 0.111;
    float coach = max(abs(trainY) - 0.057, abs(express) + 0.71 * abs(trainY) - 0.919);
    float joint = abs(cell(3.19 * express));
    float panes = max(0.026 - joint, abs(trainY - 0.011) - 0.021);
    vec3 trainColor = pigment(0.231) * (0.147 + 0.38 * dust) * smoothstep(0.0, 0.07, joint);
    trainColor += sunlit * (1.41 + treble) * (1.0 - smoothstep(-0.009, 0.003, panes)) * smoothstep(0.04, 0.21, abs(cell(17.74 * express)));
    col = mix(col, trainColor, 1.0 - smoothstep(-0.007, 0.004, coach));
    col += vec3(2.61, 1.79, 0.97) * bell(31.8 * length(vec2(express - 0.892, trainY)));
    col += sunlit * (0.21 + 0.71 * dust) * bell(17.7 * (trainY - 0.039)) * bell(4.21 * (express + 0.917));

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
