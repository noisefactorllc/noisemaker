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
    vec2 moon = p - vec2(0.471 * sin(t), 0.29 + 0.162 * cos(2.0 * t));
    float r = length(moon);
    float radius = 0.41 + 0.066 * bass;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    float tide = p.y + 0.17 - 0.06 * bass;
    float cirrus = sin(9.0 * tide + 2.0 * p.x + t) + 0.47 * sin(13.0 * p.x + 8.0 * tide - 3.0 * t);
    col += pigment(0.129) * (0.64 + 0.28 * cirrus) * bell(4.1 * (r - radius));
    float line = cell(8.5 * moon.y - 4.0 * t / TAU);
    float peel = (0.036 + 0.092 * mid) * sin(11.0 * moon.y + 4.0 * t);
    float d = max(length(moon + vec2(peel, 0.0)) - radius, (abs(line) - 0.402 + mid * 0.193) * 0.117);
    col *= smoothstep(-0.01, 0.0, d);
    col += pigment(0.34 * moon.y + 0.064) * 2.07 * (1.0 - smoothstep(-0.01, 0.0, d)) + neon(d, 0.003, 0.14);
    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = p + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(1.8 * windPos.x + 0.42 * windPos.y, 14.1 * windPos.y + 0.12 * sin(4.3 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.42 * sin(t), 0.12 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.33);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.711), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.157), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (int bankIndex = 0; bankIndex < 3; bankIndex++) {
        float rank = float(bankIndex);
        vec2 bankUV = p;
        float bankX = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        float sideWall = smoothstep(0.44, 1.71, abs(bankUV.x));
        float peakUV = relief(vec2(bankX * 3.141 + rank, 10.81 * rank + 3.16));
        float detail = relief(vec2(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
        float bankY = tide + rank * 0.091 - (0.241 + sideWall * 0.66) * (peakUV + detail * 0.164) + 0.087;
        float density = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
        vec3 cliff = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
        cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
        float frost = abs(cell(bankX * 5.3 + p.y * 0.39));
        float snow = bell(11.73 * (bankY + frost * 0.221));
        float iceFault = cell(bankX * 13.1 - 1.38 * p.y + 0.16 * detail);
        float flake = bell(13.1 * iceFault) * smoothstep(0.38, 0.79, detail);
        cliff *= 0.53 + 0.49 * detail + 0.37 * smoothstep(-0.14, 0.23, iceFault);
        cliff += sunlit * (0.096 + 0.84 * flake) * bell(7.17 * bankY);
        float crease = smoothstep(0.1, 0.397, frost) * (detail + 0.17);
        cliff += coldSky * (0.63 * snow + 0.291 * crease) + sunlit * (0.171 + 0.39 * snow) * bell(61.42 * bankY);
        col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
    }
    float h = -tide;
    float z = 1.0 / (0.21 + max(0.0, h));
    float seaX = p.x * z;
    float wave = (0.014 + 0.014 * treble) * sin(16.0 * seaX + 6.0 * z + 4.0 * t) + 0.041 * sin(5.0 * seaX + z - 4.0 * t);
    wave += 0.031 * sin(18.0 * z + 7.0 * t + 0.81 * sin(13.0 * seaX + 2.0 * t));
    float ripple = cell((z + wave) * 3.77 + 8.0 * t / TAU);
    float mask = bell((moon.x + wave) * (2.1 + 0.51 * z));
    vec3 sea = (0.047 + mask * 0.89) * neon(ripple, 0.048 + 0.017 * treble, 0.054 * sin(z + t));
    sea += pigment(-0.23) * (0.09 + 0.28 * pulse(12.0 * z + 7.0 * t)) * bell(h * 2.0);
    float imageY = h * 1.16 + wave - 0.46 + 0.06 * bass - 0.162 * cos(2.0 * t);
    float reflected = length(vec2(moon.x + 3.1 * wave, imageY)) - radius;
    float stripe = cell(8.5 * imageY - 4.0 * t / TAU);
    sea += (0.26 + 1.18 * pulse(TAU * stripe)) * pigment(0.34 * imageY + 0.064) * (1.0 - smoothstep(-0.096, 0.12, reflected));
    vec2 rippled = vec2(p.x * z, z * 2.51) + vec2(0.24 * cos(t), 0.72 * sin(t));
    float surface = relief(rippled * vec2(5.8, 9.1) + vec2(wave * 4.93));
    float foam = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    // Slabs drift over the rippled surface. A dark face separates each pair.
    vec2 iceUV = vec2(2.81 * seaX + 0.211 * cos(t), 5.1 * z + 0.71 * sin(t));
    vec2 iceID = floor(iceUV);
    vec2 ice = fract(iceUV) - vec2(0.5);
    float turn = grit(iceID);
    float slab = max(abs(ice.y) - 0.219, max(abs(ice.x) - 0.374, abs(ice.x + ice.y * (turn - 0.7)) - 0.289));
    float level = slab + 0.084 * surface - 0.036;
    float hairline = abs(ice.x + 0.211 * ice.y - 0.043 * sin(13.2 * ice.y + turn * 31.4)) - 0.007;
    float upper = smoothstep(-0.173, -0.116, ice.y);
    vec3 floe = coldSky * (0.087 + 0.39 * turn + 0.31 * surface) + sunlit * 0.41 * mask;
    floe = floe * (0.21 + 0.76 * upper) * (1.0 - 0.54 * bell(68.1 * hairline)) + sunlit * bell(47.0 * level) * (0.181 + 0.53 * mask);
    float visibility = smoothstep(0.133, 0.52, h) * smoothstep(0.33, 0.79, turn);
    col = mix(col, floe, visibility * (1.0 - smoothstep(-0.017, 0.034, level)));
    // Pressure ridges break the foreground floes into tilted, translucent facets.
    for (int bank = 0; bank < 2; bank++) {
        float layer = float(bank);
        float travel = (0.341 + layer * 0.171) * sin(t + 0.37 * layer);
        float slant = p.x + travel + 0.31 * p.y * sign(p.x);
        float fracture = slant * (3.71 - 1.73 * layer);
        float face = cell(fracture);
        float id = floor(fracture + 0.5);
        float height = 0.37 + 0.37 * sin(4.81 * id + layer);
        float altitude = p.y + 0.931 + layer * 0.073 - height * smoothstep(0.46, 1.83, abs(p.x));
        float apex = altitude + 0.146 * face + 0.611 * abs(face + 0.067);
        float grain = relief(vec2(12.13 * fracture + 9.41 * altitude, 23.15 * altitude));
        float cut = max(abs(face) - 0.45 + 0.48 * altitude, apex) + 0.029 * (grain - 0.47);
        float chill = grit(vec2(7.31 * fracture, 28.7 * p.y));
        float lineUV = face + 0.067 + 0.11 * altitude;
        float shine = bell(41.21 * lineUV);
        float cleave = cell(6.41 * altitude - 1.273 * face + 0.217 * grain);
        float prism = smoothstep(-0.036, 0.061, lineUV) * bell(3.07 * face);
        vec3 glacier = coldSky * (0.116 + 0.27 * chill + 0.981 * prism) * (0.37 + height);
        glacier += sunlit * (0.19 + 0.47 * chill) * (shine + 1.41 * bell(97.2 * apex));
        glacier += pigment(0.589) * 0.77 * bell(44.16 * (cut + 0.036)) * (chill + 0.13);
        glacier += pigment(0.587) * (0.47 + prism) * (0.42 * bell(17.3 * cleave) + 0.76 * shine) * (chill + grain);
        glacier += vec3(0.96, 0.91, 1.0) * bell(68.1 * (cut + 0.019)) * (0.11 + 0.66 * grain);
        col = mix(col, glacier, smoothstep(0.49, 0.84, abs(p.x)) * (1.0 - smoothstep(-0.011, 0.004, cut)));
    }

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
