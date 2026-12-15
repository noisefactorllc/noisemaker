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
vec3 neon(float d, float width, float tint, float footprint) {
    float span = max(width, 0.55 * footprint);
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
}

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light, float footprint) {
    float v = d / width;
    float aa = max(footprint / width, 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14, footprint);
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

    // A procession circles across the bay. The far arc passes behind the near arc.
    float horizon = p.y + 0.123 - 0.095 * bass + 0.024 * cos(4.0 * t);
    float h = abs(horizon);
    float water = 1.0 - smoothstep(-0.004, 0.004, horizon);
    float wave = sin(47.0 * h - 8.0 * t + 4.0 * p.x) + 0.42 * cos(119.0 * h - 7.0 * t - 11.0 * p.x);
    float x = p.x + water * wave * (0.009 + 0.052 * h) * (1.0 + treble);
    float shore = 0.044 * sin(x * 3.6 + t) + 0.017 * sin(19.0 * x) + 0.12;
    col = pigment(0.059) * (0.35 * bell((h - shore) * 4.7) + 0.023) * smoothstep(shore - 0.006, shore + 0.002, h);
    col += pigment(0.11) * (0.23 * bell(h * 15.0) + 0.15 * bell(12.0 * (h - shore)));
    // Wind shears the high cirrus across a slower band of luminous haze.
    vec2 windPos = vec2(x,h) + vec2(0.38 * sin(t), 0.052 * cos(2.0 * t));
    vec2 stratus = vec2(2.3 * windPos.x - 0.32 * windPos.y, 12.7 * windPos.y + 0.21 * sin(5.7 * windPos.x + t));
    float vapour = relief(stratus + vec2(-0.32 * sin(t), 0.21 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(vec2(x - sin(t), h - 0.41)) * 1.33);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.154), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.592), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    // The bases of the distant silhouettes disappear into the reflected mist.
    for (int bankIndex = 0; bankIndex < 3; bankIndex++) {
        float rank = float(bankIndex);
        vec2 bankUV = vec2(x, h);
        float bankX = bankUV.x + (0.101 + 0.12 * rank) * sin(t + 0.14 * rank);
        float sideWall = smoothstep(0.44, 1.71, abs(bankUV.x));
        if (h + rank * 0.063 < 0.098 + 1.164 * (0.286 + sideWall * 0.391)) {
            float peakUV = relief(vec2(bankX * 3.141 + rank, 10.81 * rank + 3.16));
            if (h + rank * 0.063 < 0.098 + (peakUV + 0.164) * (0.286 + sideWall * 0.391)) {
                float detail = relief(vec2(bankX * 14.1, bankUV.y * 25.16 + 7.31 * rank));
                float bankY = h + rank * 0.063 - (0.286 + sideWall * 0.391) * (peakUV + detail * 0.164) + 0.018;
                float density = (0.66 + 0.31 * lightReach) / (1.16 + rank * rank * 1.63);
                vec3 cliff = coldSky * (0.076 + 0.141 * detail + density) + sunlit * (0.33 + detail) * density;
                cliff += sunlit * (0.24 + 0.79 * detail) * bell(71.0 * bankY);
                float houseUV = bankX * (16.4 - 2.47 * rank);
                float slope = bankY + 0.039 * sin(floor(houseUV) * 15.06);
                float rooftop = max(abs(fract(houseUV) - 0.5) - 0.34, slope - 0.047 + 0.053 * abs(fract(houseUV) - 0.5));
                float chimney = max(abs(fract(houseUV) - 0.69) - 0.076, slope - 0.068);
                float loft = min(rooftop, chimney);
                float windowUV = min(abs(cell(houseUV * 2.1)), abs(cell(h * 34.0)));
                float lights = smoothstep(0.16, 0.38, windowUV) * pulse(floor(houseUV) * 2.71 + rank + 2.0 * t);
                cliff += sunlit * (1.37 + 0.5 * treble) * lights * bell(22.8 * bankY);
                bankY = min(bankY, loft);
                col = mix(col, cliff, 1.0 - smoothstep(-0.011, 0.004, bankY));
            }
        }
    }
    // A rotating beacon sweeps above the distant roofs, mirrored by the swell.
    vec2 beacon = vec2(x + 1.13 + 0.21 * cos(t), h - 0.649);
    if (abs(beacon.x) < 0.37) {
        float taper = 0.044 - 0.057 * beacon.y;
        float lightHouse = max(abs(beacon.x) - taper, max(beacon.y + 0.041, -beacon.y - 0.598));
        float cap = max(abs(beacon.x) - 0.083, abs(beacon.y) - 0.071);
        float top = max(abs(beacon.x) * 0.77 + beacon.y - 0.139, 0.058 - beacon.y);
        float tower = min(top, min(cap, lightHouse));
        float stripe = pulse(43.17 * beacon.y + 2.06 * beacon.x);
        vec3 brick = mix(coldSky, sunlit, 0.381 * stripe) * (0.063 + 0.127 * stripe + 0.39 * bell(59.3 * (beacon.x - 0.036)));
        col = mix(col, brick, 1.0 - smoothstep(-0.007, 0.006, tower));
        float balcony = max(abs(beacon.x) - 0.104, abs(beacon.y + 0.059) - 0.009);
        float grille = 0.173 + 0.87 * smoothstep(0.027, 0.11, abs(cell(beacon.x * 23.71)));
        float beaconGlass = max(abs(beacon.x) - 0.054, abs(beacon.y) - 0.047);
        col += sunlit * (0.19 + 1.63 * grille) * (1.0 - smoothstep(-0.006, 0.004, beaconGlass));
        col += coldSky * 0.68 * bell(121.0 * balcony);
        float slit = max(abs(beacon.x - 0.017) - 0.011, 0.163 * (abs(cell(8.19 * beacon.y)) - 0.116));
        col += sunlit * 1.13 * bell(147.9 * slit) * smoothstep(0.138, 0.24, -beacon.y) * (1.0 - smoothstep(0.41, 0.47, -beacon.y));
    }
    float search = bell((beacon.y - 0.133 * beacon.x * cos(2.0 * t)) / (0.016 + 0.087 * abs(beacon.x)));
    col += sunlit * (0.38 + wisps) * search * pulse(3.0 * t) * bell(1.37 * beacon.x);
    col += vec3(3.1, 1.94, 0.717) * (0.41 + pulse(3.0 * t)) * bell(length(beacon) * 19.11);

    float rippleField = 0.5;
    if (water > 0.0) {
        rippleField = relief(vec2(8.47 * x + 0.87 * sin(t), h * 34.07 + 0.76 * cos(3.0 * t)));
    }
    float sparkle = bell(23.46 * (rippleField - 0.69));
    // Start at the back of the orbit and visit the nearer angular neighbour first.
    float farSlot = 4.5 - 9.0 * t / TAU;
    float first = floor(farSlot + 0.5);
    float direction = 2.0 * step(farSlot, first) - 1.0;
    // Measure strokes across whole pixel quads before culling distant material detail.
    for (int i = 0; i < 9; i++) {
        float order = float(i);
        float offset = floor((order + 1.0) * 0.5) * (1.0 - 4.0 * fract(order * 0.5));
        float k = first + direction * offset;
        if (k < 0.0) { k += 9.0; }
        if (k >= 9.0) { k -= 9.0; }
        float orbit = k * TAU / 9.0 + t;
        float proximity = pulse(orbit);
        float s = 0.099 + 0.464 * proximity * proximity;
        float drift = (1.79 + 0.17 * mid) * sin(orbit);
        vec2 q = vec2(x - drift, h + 0.047 * s) / s;
        float height = 0.837 + 0.171 * sin(4.0 * t + 1.41 * k);
        vec2 lantern = rot(q - vec2(0.0, height), 0.23 * sin(3.0 * t + k));
        float r = length(lantern * vec2(1.24, 0.91));
        float d = max(r - 0.384, abs(lantern.y) - 0.32);
        float tint = 0.035 * sin(orbit) + 0.52 * proximity;
        vec3 dye = pigment(tint);
        vec3 halo = dye * bell(r * 2.4) * (0.84 + treble * 0.56);
        float deck = q.y - 0.207 - 0.37 * q.x * q.x;
        float hull = max(max(deck, -deck - 0.197 + 0.317 * abs(q.x)), abs(q.x) - 0.586);
        float mast = max(abs(q.y - height * 0.47) - height * 0.28, abs(q.x) - 0.008);
        float glassWidth = fwidth(d);
        float hullWidth = fwidth(hull);
        float mastWidth = fwidth(mast);
        if (abs(q.x) < 0.914 && q.y < 1.681) {
            float inside = 1.0 - smoothstep(-0.016, 0.005, d);
            if (inside > 0.0) {
                float ribs = cell(lantern.x * 9.0 / max(0.32, 1.0 - 2.3 * lantern.y * lantern.y));
                vec3 paper = dye * (0.37 + 1.42 * bell(4.7 * r)) * (1.0 - 0.4 * bell(ribs * 13.0));
                paper += vec3((1.7 + 0.74 * sin(8.0 * t + k)) * bell(11.0 * r));
                float vellum = grit(32.0 * lantern);
                float calligraphy = bell(11.0 * cell(4.61 * r + 0.184 * sin(29.0 * lantern.x + 8.63 * lantern.y)));
                paper *= (0.817 + 0.33 * vellum) * (1.0 - 0.346 * calligraphy);
                col = mix(col, paper, inside);
            }
            col += enamel(d, 0.018, tint + 0.074, q.y * 6.0 + t, glassWidth);
            col += halo;

            float capRib = max(abs(abs(lantern.y) - 0.309) - 0.026, abs(lantern.x) - 0.207);
            col = mix(col, sunlit * 0.31, 1.0 - smoothstep(-0.004, 0.003, capRib));
            if (hull < 0.004) {
                float timber = 0.67 * grit(q * vec2(5.7, 41.7)) + 0.33 * pulse(q.y * 91.0);
                float panes = max(abs(cell(7.0 * q.x)) - 0.31, 7.0 * abs(deck + 0.067) - 0.189);
                vec3 craft = mix(coldSky, sunlit, timber) * (0.043 + 0.27 * timber);
                craft += sunlit * (1.021 + pulse(7.0 * t + k)) * (1.0 - smoothstep(-0.014, 0.014, panes));
                col = mix(col, craft, 1.0 - smoothstep(-0.013, 0.003, hull));
            }
            float stay = max(abs(abs(q.x) - 0.371 * (height - q.y)) - 0.004, max(q.y - height + 0.227, 0.197 - q.y));
            col += sunlit * 0.73 * bell(97.0 * stay);
            col += neon(hull, 0.009, tint, hullWidth) * 0.39;
            col += neon(mast, 0.007, 0.38, mastWidth) * 0.4;
        } else {
            col += halo;
        }
    }
    col += water * pigment(0.164) * (0.12 + 0.25 * treble) * ridge(cos(71.0 * h - 10.0 * t + 1.8 * sin(x * 8.0 + 4.0 * t))) * bell(h * 3.6);
    col *= 1.0 - water * (0.47 + 0.26 * wave);
    col *= 1.0 + water * (rippleField - 0.517);
    col += sunlit * water * sparkle * (0.27 + 0.64 * lightReach) * (0.23 + 0.86 * ridge(cos(8.4 * x - 3.0 * t)));
    col += neon(horizon, 0.002, 0.01, fwidth(horizon)) * 0.18;
    // Rope and weathered posts pass close to the viewer at the quay.
    float quay = p.x * 0.863 + 0.29 * sin(t);
    float piling = cell(quay);
    float topY = p.y + 0.573 - 0.176 * cos(5.3 * floor(quay + 0.5));
    float post = max(abs(piling) - 0.061, topY);
    float rope = abs(p.y + 0.784 + 0.861 * abs(piling) * (1.0 - abs(piling))) - 0.013;
    float dock = min(post, rope);
    if (dock < 0.009) {
        vec3 wood = coldSky * 0.056 + sunlit * (0.131 + 0.42 * rippleField) * bell(112.1 * dock);
        float fibres = grit(vec2(127.1 * quay, 3.17 * p.y));
        float wrap = bell(6.7 * cell(41.3 * topY)) * bell(13.7 * (topY + 0.111));
        wood += sunlit * (0.23 * wrap + 0.63 * bell(73.4 * topY)) * (0.34 + fibres);
        wood += coldSky * 0.164 * fibres * bell(43.2 * (piling + 0.036));
        col = mix(col, wood, 1.0 - smoothstep(-0.004, 0.008, dock));
    }
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
