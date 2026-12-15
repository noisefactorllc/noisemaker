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
    vec2 moon = p - vec2(0.25 * sin(t), 0.32 + 0.09 * cos(t));
    float r = length(moon);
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
    vec2 stratus = vec2(1.3 * windPos.x - 0.57 * windPos.y, 6.4 * windPos.y + 0.43 * sin(2.8 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.57 * sin(t), 0.43 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.51);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.788), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.278), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // Two planes of architecture close around a moving causeway.
    float street = 0.172 * cos(2.0 * t);
    float h = -p.y - 0.16 + 0.061 * bass;
    float z = 1.0 / (0.078 + max(0.0, h));
    float side = p.x - street;
    col += pigment(0.209) * (0.49 + 0.3 * sin(5.0 * p.x + 2.0 * t)) * bell(4.31 * h);
    // The far canyon holds the stacks of a second city silhouetted against a copper moon.
    float sunDisc = length(moon - vec2(0.219, 0.051)) - 0.246;
    float refraction = relief(moon * vec2(5.67, 36.2) + vec2(0.49 * sin(2.0 * t), 0.19 * cos(t)));
    col += sunlit * (0.846 + 0.97 * refraction) * (1.0 - smoothstep(-0.037, 0.004, sunDisc));
    col += sunlit * (0.31 + 0.58 * threadLight) * bell(4.11 * sunDisc);
    for (int row = 0; row < 2; row++) {
        float rank = float(row);
        float block = (side + 0.03 * cos(t + rank)) * (29.3 - 8.67 * rank);
        float offset = floor(block + 0.5);
        float seedBlock = grit(vec2(offset, rank * 7.11));
        float height = 0.23 + 0.36 * seedBlock + 0.17 * rank;
        float tower = max(abs(cell(block)) - 0.463, -h - height * smoothstep(0.017, 1.07, abs(side)));
        float strip = smoothstep(0.19, 0.47, abs(cell(p.y * 58.63)));
        float grain = grit(vec2(offset, floor(p.y * 56.01)));
        vec3 skyline = coldSky * (0.26 + 0.31 * grain) + sunlit * (0.31 + 0.75 * strip * grain) * (0.31 + 0.71 * wisps);
        col = mix(col, skyline, 1.0 - smoothstep(-0.023, 0.009, tower));
    }
    for (int i = 0; i < 2; i++) {
        float layer = float(i);
        float block = side * (11.0 - 5.8 * layer) + 0.62 * sin(2.0 * t + layer);
        float id = floor(block);
        float wave = id * 5.5 + (3.0 + layer) * t;
        float height = 0.19 + 0.31 * pulse(wave) + layer * (0.162 + 0.221 * cos(2.71 * id + t)) + 0.16 * mid;
        height *= smoothstep(0.13, 1.29, abs((id + 0.5) / (11.0 - 5.8 * layer)));
        float facade = abs(fract(block) - 0.5) - 0.372 - 0.075 * sin(id * 8.16);
        float building = max(max(facade, p.y - height), 0.145 + 0.214 * layer - abs(side));
        float pane = floor(p.y * 23.0) + floor(block * 4.0) * 7.77;
        float lit = smoothstep(0.24 - treble, 0.86, cos(pane * 2.26 + 3.0 * t));
        float win = min(abs(cell(block * 4.0)), abs(cell(p.y * 23.0)));
        float tint = 0.134 * sin(id * 5.1) + 0.218 * layer;
        col *= smoothstep(-0.012, 0.0, building);
        float margin = fract(block) - 0.5;
        float vane = max(abs(margin - 0.164) - 0.011, abs(p.y - height) - 0.134);
        float crown = max(abs(margin + 0.007) - 0.231, p.y - height - 0.057);
        float antenna = min(crown, vane);
        float radio = bell(33.8 * (margin - 0.164)) * bell(138.6 * (p.y - height - 0.129));
        vec2 facadeUV = vec2(block * 4.3, 34.1 * p.y);
        float streak = relief(facadeUV);
        float edge = bell(5.3 * (margin + 0.29 * sign(side)));
        vec3 skin = mix(coldSky, sunlit, edge) * (0.058 + 0.24 * streak);
        skin += sunlit * (0.083 + 0.51 * edge) * bell(77.0 * (p.y - height - 0.02));
        float occupied = (1.0 - smoothstep(-0.003, 0.001, antenna)) * smoothstep(0.21 + 0.25 * layer, 0.39 + 0.25 * layer, abs(side));
        col = mix(col, skin, max(occupied, 1.0 - smoothstep(-0.011, 0.004, building)));
        col += sunlit * 3.61 * radio * pulse(wave) * occupied;
        col += neon(building, 0.007, tint) * (0.33 + 0.3 * layer);
        col += pigment(tint - 0.112) * (0.082 + smoothstep(0.08, 0.26, win) * (0.13 + 1.63 * lit)) * (1.0 - smoothstep(-0.01, 0.0, building));
    }
    // Commuter barges cross the skyline above the elevated highway.
    for (int ship = 0; ship < 3; ship++) {
        float rowShip = float(ship);
        float way = side - 1.97 * sin(t + rowShip * 1.97);
        float elevation = p.y - 0.34 - 0.217 * rowShip - 0.054 * sin(3.0 * t + way + rowShip);
        float barge = max(abs(way) - 0.181, abs(elevation) + 0.083 * abs(way) - 0.034);
        float blade = max(abs(way + 0.039) - 0.066, abs(elevation - 0.041) - 0.018);
        float porthole = bell(9.1 * cell(21.0 * way)) * bell(176.4 * elevation);
        vec3 hull = coldSky * 0.136 + sunlit * 1.72 * porthole;
        col = mix(col, hull, 1.0 - smoothstep(-0.004, 0.004, min(barge, blade)));
        float wake = elevation + 0.017;
        float engine = way + 0.169 * cos(t + rowShip * 1.97);
        col += coldSky * (0.39 + 1.41 * pulse(6.0 * t + rowShip)) * bell(78.31 * wake) * bell(12.6 * engine);
    }
    float transit = p.y - 0.117 - 0.064 * cos(side * 3.17 + t);
    float abutment = max(abs(cell(2.47 * side)) - 0.048, transit);
    float duct = min(abs(transit) - 0.027, abutment);
    float station = smoothstep(0.089, 0.317, abs(side));
    col = mix(col, 0.079 * coldSky, station * (1.0 - smoothstep(-0.009, 0.0, duct)));
    float car = smoothstep(0.15, 0.37, abs(cell(side * 14.1 - 16.0 * t / TAU)));
    col += sunlit * station * bell(111.0 * (transit - 0.014)) * (0.17 + 1.26 * car);
    col += coldSky * bell(7.43 * h) * (0.13 + 0.39 * wisps);
    float x = side * z;
    float lane = cell(abs(x) * 3.3);
    float reflectX = side + 0.011 * sin(56.0 * z + 8.0 * t);
    vec3 road = pigment(0.154 * sin(floor(reflectX * 7.0))) * bell(4.61 * h) * (0.26 + 0.68 * pulse(57.0 * reflectX));
    road += neon(abs(x) - 1.28, 0.019, 0.269);
    road += neon(abs(x) - 0.86, 0.009, 0.018);
    float rush = ridge(cos(4.2 * z + 15.0 * t + 2.9 * floor(abs(x) * 3.3 + 0.5)));
    road += neon(lane, 0.042, -0.195) * rush * smoothstep(0.41, 1.3, abs(x));
    float asphalt = relief(vec2(x * 6.3, z * 18.2 + 1.09 * sin(t)));
    float puddle = smoothstep(0.27, 0.72, asphalt);
    float reflection = pulse(49.3 * reflectX + 0.81 * asphalt);
    road *= 0.44 + 0.91 * asphalt;
    road += mix(sunlit, coldSky, reflection) * puddle * (0.177 + 0.43 * reflection) * bell(1.19 * h);
    float dash = smoothstep(0.19, 0.36, abs(cell(2.37 * z + 9.0 * t / TAU)));
    road += vec3(0.69, 0.58, 0.41) * bell(44.4 * (abs(x) - 0.53)) * dash;
    col = mix(col, road, smoothstep(-0.003, 0.014, h));
    col += pigment(0.222) * 0.67 * bell(h * 27.0);

    // Close bridge trusses and the lights racing down the rail.
    float depth = max(0.051, abs(side));
    float railY = (p.y + 0.161 - 0.061 * bass) / depth;
    float girder = 1.33 / depth + 5.0 * t / TAU;
    float joist = abs(cell(girder));
    float girderD = max(joist - 0.057, abs(railY + 0.06) - 0.204);
    float railD = min(abs(railY + 0.236) - 0.039, abs(railY - 0.111) - 0.019);
    float brace = max(abs(joist + 1.31 * railY - 0.17) - 0.026, abs(railY + 0.061) - 0.174);
    float scaffold = min(railD, min(girderD, brace));
    float railFade = smoothstep(0.18, 0.64, depth);
    vec3 iron = coldSky * (0.046 + 0.21 * bell(83.1 * scaffold)) + sunlit * bell(117.1 * (railY - 0.124)) * (0.31 + wisps);
    col = mix(col, iron, railFade * (1.0 - smoothstep(-0.006, 0.004, scaffold)));
    float runner = bell(83.1 * (railY + 0.231)) * ridge(cos(11.63 / depth + 17.0 * t));
    col += railFade * (2.71 * sunlit * runner + coldSky * bell(139.4 * (railY + 0.191)));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
