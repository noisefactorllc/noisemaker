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
vec3 neon(float d, float width, float tint, float footprint) {
    float span = max(width, 0.55 * footprint);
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
    float pixelY = 2.0 / (resolution.y * zoom);
    vec2 moon = p - vec2(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    float r = length(moon);
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    if (p.y > -0.641) {
        vec2 stars = rot(p, 0.12 * sin(t)) * 13.0;
        vec2 center = floor(stars);
        vec2 seed = fract(center * vec2(0.1317, 0.0931));
        seed += vec2(dot(seed, seed.yx + vec2(19.19)));
        float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
        float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
        col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(5.1 * windPos.x + 0.37 * windPos.y, 4.4 * windPos.y + 0.33 * sin(4.3 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.37 * sin(t), 0.33 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.315), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.128), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // A thin lunar crescent is dimly visible through the upper veil.
    vec2 lunar = p - vec2(-0.86 + 0.29 * sin(t), 0.64 + 0.087 * cos(t));
    if (p.y > -0.641) {
        float crescent = max(length(lunar) - 0.153, 0.161 - length(lunar - vec2(0.066, 0.016)));
        col *= 0.42 + 0.39 * vapour;
        col += vec3(1.23, 1.57, 1.66) * (1.0 - smoothstep(-0.006, 0.007, crescent));
        col += coldSky * 0.71 * bell(7.93 * length(lunar));
    }
    // Curtains slide at different rates. Capillary rays lean with the folds.
    for (int i = 0; i < 4; i++) {
        float k = float(i);
        float drift = 3.1 * p.x + 1.85 * k - (1.0 + k) * t;
        float arc = 0.141 * p.x * p.x + 0.134 * sin(3.3 * p.x + t);
        float x = p.x + 0.14 * p.y * sin(drift) + 0.072 * sin(2.0 * drift - t);
        float billow = sin(drift + x) + 0.38 * cos(7.64 * x + k - 3.0 * t);
        float front = p.y - 0.024 - arc - 0.068 * k - (0.174 + 0.094 * mid) * billow;
        float ribbonWidth = fwidth(front);
        if (front > -0.17) {
            float rays = 0.13 + 0.42 * pulse(31.0 * x - 7.0 * t) + (0.64 + 1.24 * treble) * ridge(cos(x * (73.0 + 4.0 * k) + 3.1 * sin(5.0 * x - t)));
            float ribbon = (0.22 + 0.83 * pulse(drift - 4.0 * t)) * (0.46 + 1.17 * relief(vec2(x * 10.9 + 0.547 * cos(t), 3.7 * front + k * 7.29))) * exp(-abs(front) * (3.41 + 0.68 * k - 1.53 * bass));
            col += pigment(0.081 * k + 0.38 * front) * ribbon * rays * smoothstep(-0.063, 0.0, front);
            col += neon(front, 0.0071, 0.038 * k, ribbonWidth) * (0.49 - 0.08 * k) * ribbon * smoothstep(-0.17, -0.081, front);
        }
    }

    // A snow bank, a lone warm lodge, and its trail of wind-sheared smoke.
    float nearX = p.x + 0.69 * sin(t);
    float snowY = 1.0;
    if (p.y < -0.61) {
        float powder = relief(vec2(nearX * 2.93, 4.71));
        snowY = p.y + 0.788 - 0.247 * (powder - 0.61);
    }
    // Cull ridges above their tallest trees and behind the opaque snow bank.
    // Evaluate the branch slope analytically so the pixel footprint is valid in a partial quad.
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        if (snowY > -0.009 && p.y < 0.483 - 0.108 * k) {
            float x = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
            vec2 torus = vec2(cos(x), sin(x));
            vec2 rockPos = (2.21 + 0.32 * k) * torus + vec2(13.73 * k, 7.31 * k);
            float slope = relief(rockPos) - 0.564;
            float chips = grit(rockPos * 11.67);
            float bluff = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
            float hill = (0.39 + 0.103 * bass) * slope + 0.236 * bluff + (chips - 0.5) * 0.034;
            float d = p.y + 0.319 + k * 0.175 - hill;
            if (d < max(0.327, 0.116 + 0.067 * k)) {
                vec2 faceUV = rockPos * 3.07 + vec2(5.3, -11.4) * p.y;
                float rock = relief(faceUV);
                float facetsLit = grit(rockPos * 19.07 + vec2(p.y * 27.4));
                float facet = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
                float density = 1.0 / (1.0 + k * k * 0.81);
                float slopeFacing = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
                float litRock = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
                vec3 crust = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
                crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
                // Sparse firs become tall split boughs as they pass into the foreground.
                float pineGrid = x * 25.0 / TAU;
                float pineID = floor(pineGrid + 0.5);
                float pine = fract(pineGrid + 0.5) - 0.5;
                float heightTree = (0.091 + k * 0.057) * (0.63 + 0.36 * cos(pineID * TAU * 11.0 / 25.0 + k));
                float frond = d / heightTree;
                float branch = 36.0 * frond + 2.3 * pine;
                float canopy = abs(pine) + 0.39 * frond + 0.063 * sin(branch) - 0.377;
                float conifer = max(min(canopy, abs(pine) - 0.029), frond - 1.0);
                vec3 needles = crust * (0.328 + 0.24 * cos(45.0 * frond)) + sunlit * 0.19 * bell(11.2 * canopy) * facet;
                float edgeSlope = abs(0.39 + 2.268 * cos(branch)) / heightTree;
                float edgeWidth = clamp(0.6 * pixelY * (edgeSlope + (1.81 + k * 0.337) * 25.0 / TAU), 0.03, 0.16);
                col = mix(col, needles, 1.0 - smoothstep(-edgeWidth, edgeWidth, conifer));
                col = mix(crust, col, smoothstep(-0.009, 0.006, d));
                float rimFade = 1.0 - smoothstep(0.207, 0.326, d);
                col += sunlit * rimFade * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
                col += coldSky * rimFade * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
            }
        }
    }

    vec2 cabin = vec2(nearX - 0.413, p.y + 0.723);
    float chimney = max(abs(cabin.x - 0.117) - 0.021, cabin.y - 0.276);
    float smokeY = max(0.0, cabin.y - 0.25);
    float smokeX = cabin.x - 0.116 + 0.066 * (wisps - 0.5) - smokeY * (0.471 + 0.271 * sin(9.4 * cabin.y - 3.0 * t));
    float smoke = bell(smokeX / (0.019 + 0.206 * smokeY)) * bell(2.8 * smokeY) * smoothstep(0.0, 0.076, smokeY);
    col += vec3(0.57, 0.69, 0.81) * smoke * (0.29 + 0.77 * wisps);
    float roof = cabin.y + 0.718 * abs(cabin.x) - 0.289;
    float lodge = max(abs(cabin.x) - 0.213, max(cabin.y - 0.133, -cabin.y - 0.17));
    float eaves = max(abs(roof) - 0.017, abs(cabin.x) - 0.262);
    float hut = min(max(chimney, -cabin.y), min(lodge, min(eaves, max(roof, -cabin.y + 0.051))));
    if (hut < 0.01) {
        float windows = max(abs(fract(11.31 * cabin.x + 0.5) - 0.5) - 0.288, 10.1 * abs(cabin.y - 0.072) - 0.287);
        float split = abs(fract(11.31 * cabin.x + 0.5) - 0.5);
        float frame = min(0.069 * split, abs(cabin.y - 0.072));
        float mullion = smoothstep(0.001, 0.006, frame) * (1.0 - smoothstep(0.161, 0.187, abs(cabin.x)));
        float boards = bell(6.1 * (fract(36.17 * cabin.y) - 0.5));
        float rafters = bell(7.17 * (fract(22.37 * cabin.x + 0.5) - 0.5));
        float shingle = relief(vec2(21.61 * cabin.x, 31.17 * cabin.y));
        vec3 cottage = coldSky * (0.061 + 0.27 * boards) * (0.29 + shingle);
        cottage += pigment(0.757) * (0.13 + 0.41 * rafters) * bell(21.31 * (roof + 0.067));
        cottage += vec3(0.49, 0.71, 1.0) * (0.31 + 0.57 * shingle) * bell(79.1 * (roof - 0.006));
        cottage += pigment(0.767) * mullion * (2.71 + 1.09 * pulse(7.0 * t + 13.17 * cabin.x)) * (1.0 - smoothstep(-0.061, 0.041, windows));
        float attic = length(vec2(cabin.x, cabin.y - 0.191));
        cottage += pigment(0.761) * (1.07 * bell(83.1 * attic) + 0.71 * bell(161.1 * (attic - 0.029)));
        col = mix(col, cottage, 1.0 - smoothstep(-0.007, 0.009, hut));
    }
    if (snowY < 0.005) {
        float snowTex = relief(vec2(12.4 * nearX, 41.1 * p.y));
        vec3 snow = coldSky * (0.11 + 0.49 * snowTex * snowTex + 0.32 * bell(61.43 * snowY));
        snow += pigment(0.763) * bell(8.9 * length(cabin)) * (0.71 + snowTex);
        col = mix(col, snow, 1.0 - smoothstep(-0.009, 0.004, snowY));
    }
    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
