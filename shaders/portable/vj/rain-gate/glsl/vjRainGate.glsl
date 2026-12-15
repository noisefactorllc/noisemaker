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
    vec2 moon = p - vec2(0.211 * cos(2.0 * t), 0.229 + 0.067 * sin(3.0 * t));
    float r = length(moon);
    float radius = 0.53 + 0.066 * bass;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    vec2 stars = rot(p, 0.12 * sin(t)) * 13.0;
    vec2 center = floor(stars);
    vec2 seed = fract(center * vec2(0.1317, 0.0931));
    seed += vec2(dot(seed, seed.yx + vec2(19.19)));
    float flicker = 19.0 * fract((seed.x + seed.y) * seed.y);
    float star = length(fract(stars) - vec2(0.5) - 0.36 * sin(vec2(flicker, 3.1 * flicker)));
    col += vec3(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * treble));

    // A descending veil repeats inside the deeper arch. Hits spread across the water.
    float h = -p.y - 0.162 + 0.063 * bass;
    float z = 1.0 / (0.201 + max(0.0, h));
    float water = smoothstep(-0.005, 0.004, h);
    float wave = (0.012 + 0.014 * treble) * sin(22.0 * p.x * z + 7.0 * z + 5.0 * t);
    wave += 0.039 * sin(8.0 * p.x * z + 21.0 * z + 8.0 * t);
    vec2 mirror = moon + water * vec2(wave * 1.67, 1.85 * h + 1.27 * wave);
    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = mirror + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(2.1 * windPos.x - 0.55 * windPos.y, 6.2 * windPos.y + 0.14 * sin(3.2 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.55 * sin(t), 0.14 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.33);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.159), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.489), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (int bankIndex = 0; bankIndex < 3; bankIndex++) {
        float rank = float(bankIndex);
        vec2 bankUV = mirror;
        float bankX = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        float sideWall = smoothstep(0.44, 1.71, abs(bankUV.x));
        float peakUV = relief(vec2(bankX * 3.141 + rank, 10.81 * rank + 3.16));
        float detail = relief(vec2(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
        float bankY = abs(h) + rank * 0.091 - (0.241 + sideWall * 0.149) * (peakUV + detail * 0.164) + 0.087;
        float density = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
        vec3 cliff = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
        cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
        float pierTick = (3.1 + rank * 0.91) * bankX;
        float column = abs(cell(pierTick));
        float vault = length(vec2(0.5 - column, 1.97 * max(0.0, bankY - 0.063)));
        float crenel = max(0.391 - vault, bankY - 0.336 - 0.163 * sideWall);
        float heightBit = grit(vec2(floor(pierTick + 0.5), rank * 18.1));
        float battlement = max(column - 0.196, bankY - 0.327 - 0.298 * heightBit);
        float ruin = max(min(crenel, battlement), 0.719 - abs(mirror.x));
        cliff += sunlit * (0.346 * bell(49.3 * (vault - 0.396)) + 0.81 * bell(31.4 * column)) * relief(20.3 * mirror);
        bankY = min(bankY, ruin);
        col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
    }
    float arch = length(vec2(mirror.x, max(0.0, mirror.y))) - radius;
    float pathRadius = length(vec2(mirror.x, max(0.0, mirror.y)));
    float current = cell(3.19 * pathRadius + 3.0 * t / TAU);
    float distanceGate = bell(7.6 * current) * (1.0 - smoothstep(-0.137, 0.007, arch));
    col *= 0.27 + 0.73 * smoothstep(-0.191, 0.037, arch);
    col += sunlit * 0.38 * distanceGate;
    float shade = 1.0 - smoothstep(-0.037, 0.0, arch);
    float stoneUV = cell(5.48 * angleOf(vec2(mirror.x, max(0.0, mirror.y))) + mirror.y * 5.7);
    float voussoir = cell(11.0 * angleOf(vec2(mirror.x, max(0.0, mirror.y))) / 3.14159265 + min(0.0, mirror.y) * 7.0);
    float lintel = abs(arch - 0.083) - 0.107 + 0.019 * bell(26.2 * (abs(voussoir) - 0.483));
    float basalt = relief(22.14 * mirror);
    vec3 portal = coldSky * (0.17 + 0.58 * basalt) * (0.37 + 0.74 * bell(6.83 * stoneUV));
    portal += sunlit * (0.29 + basalt) * (bell(96.27 * lintel) + 0.47 * bell(137.1 * (arch - 0.078)));
    float bezel = max(abs(arch - 0.131) - 0.041, 0.117 * (abs(voussoir) - 0.376));
    portal += sunlit * (0.19 + 0.91 * basalt) * bell(124.71 * bezel);
    portal *= 0.36 + 0.463 * smoothstep(-0.37, 0.49, voussoir);
    col = mix(col, portal, 1.0 - smoothstep(-0.006, 0.001, lintel));
    col += pigment(0.076) * bell(3.7 * arch) * 0.41;
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float gate = arch + 0.073 * k * k + 0.028 * sin(k + 4.0 * t);
        float arc = angleOf(mirror);
        float lane = (21.0 + 7.0 * k) * mirror.x + 0.31 * sin(5.0 * mirror.y - 2.0 * t + k);
        float id = floor(lane + 0.5);
        float head = 10.0 * mirror.y + 6.9 * sin(id * 2.39) + (11.0 + k) * t;
        float drop = ridge(cos(head)) + 0.241 * pulse(head - 1.2);
        float tint = -0.097 + 0.045 * k;
        col += enamel(gate, 0.022 - 0.005 * k, 0.18 - 0.071 * k, 4.0 * arc + 6.0 * t) * (0.92 - 0.29 * k);
        col += neon(cell(lane), 0.073, tint) * (0.471 + 0.81 * mid) * drop * shade;
    }
    float pool = length(vec2(mirror.x, (h - 0.24) * 4.6));
    float splash = cell(3.7 * pool - 6.0 * t / TAU);
    vec3 sea = pigment(0.01) * (0.12 + 0.81 * bell(12.0 * splash)) * bell(1.43 * pool);
    sea += pigment(-0.067) * bell(8.0 * h) * (0.67 + 0.41 * pulse(22.0 * mirror.x - 2.0 * t));
    col = mix(col, sea + col * (0.39 + 0.25 * sin(23.0 * z + 7.0 * t)), water);
    col += neon(h, 0.004, 0.121) * 0.48;
    float spray = relief(vec2(8.36 * p.x * z + 0.43 * sin(t), 27.14 * z + 1.19 * cos(3.0 * t)));
    col += water * (coldSky * 0.41 + sunlit * ridge(cos(3.19 * p.x - 2.0 * t))) * bell(19.7 * (spray - 0.689)) * bell(1.07 * pool);
    // Wet stairs disappear into the water, lit along their broken risers.
    float stairUV = (h + 0.221) * 6.71;
    float row = floor(stairUV);
    float width = 0.191 + 0.039 * row;
    float streamX = (moon.x + 0.061 * wave) * (1.0 - 0.34 * h);
    float riser = abs(streamX) - width + (spray - 0.517) * 0.011;
    float grout = abs(cell(streamX * 5.81 + 0.491 * row));
    float faceY = fract(stairUV);
    float top = smoothstep(0.21, 0.29, faceY);
    float salt = grit(vec2(streamX * 27.3, faceY * 3.14 + row));
    vec3 stairs = coldSky * (0.041 + 0.68 * top * salt) + sunlit * (0.341 + 0.51 * spray) * bell(13.07 * (faceY - 0.23));
    stairs *= 0.58 + 0.42 * smoothstep(0.007, 0.061, grout);
    stairs += pigment(0.411) * 0.87 * bell(143.3 * (riser + 0.039)) * top;
    float landing = 1.0 - smoothstep(0.17, 0.23, abs(mirror.x));
    col = mix(col, stairs, water * (1.0 - smoothstep(-0.011, 0.009, riser)) * (0.91 - 0.46 * landing * bell(4.61 * h)));
    // Worn stone balusters anchor the gate and carry the lights down to the viewer.
    float depthTick = floor((h + 0.16) * 3.01);
    float breadth = 0.371 + 0.104 * depthTick;
    float postX = abs(moon.x) - breadth;
    float postY = h - depthTick / 3.01;
    float postD = max(abs(postX) - 0.034 - 0.007 * depthTick, abs(postY) - 0.113);
    float ledge = max(abs(postX) - 0.067, abs(postY + 0.094) - 0.021);
    float column = min(ledge, postD);
    vec3 rock = coldSky * (0.061 + 0.21 * basalt) * (0.31 + 0.43 * smoothstep(-0.013, 0.011, postX));
    rock += sunlit * 0.76 * bell(101.0 * ledge) * (0.21 + basalt);
    float cap = length(vec2(postX, postY + 0.066));
    float enabled = smoothstep(0.19, 0.29, h);
    col = mix(col, rock, enabled * (1.0 - smoothstep(-0.004, 0.007, column)));
    col += enabled * sunlit * (0.491 + 1.26 * pulse(4.0 * t - depthTick)) * bell(44.3 * cap);
    float foamY = bell(31.27 * (h - 0.067));
    col += sunlit * (0.11 + 0.73 * ridge(cos(27.1 * mirror.x + 4.0 * t))) * foamY * bell(7.23 * (abs(mirror.x) - 0.479));
    float fineRain = p.x * 43.71 + p.y * 4.31;
    float drops = ridge(cos(p.y * 11.21 + 17.0 * t + 25.3 * sin(18.73 * floor(fineRain + 0.5))));
    col += coldSky * bell(15.46 * cell(fineRain)) * drops * (0.39 + 0.73 * treble) * (0.26 + 0.41 * lightReach);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
