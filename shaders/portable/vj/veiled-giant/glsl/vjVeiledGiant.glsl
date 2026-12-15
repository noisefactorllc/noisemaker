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
    vec2 moon = p - vec2(-0.228 + 0.354 * sin(t), 0.17 + 0.119 * cos(2.0 * t));
    float r = length(moon);
    float radius = 0.613 + 0.066 * bass;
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
    vec2 stratus = vec2(1.43 * windPos.x + 0.32 * windPos.y, 9.2 * windPos.y + 0.52 * sin(2.5 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.32 * sin(t), 0.52 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.539), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.026), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    vec2 q = rot(moon, 0.219 + 0.19 * mid + 0.115 * sin(2.0 * t));
    float disc = 1.0 - smoothstep(-0.005, 0.0, r - radius);
    col *= 1.0 - disc;
    float limb = sqrt(max(0.0, 1.0 - r * r / (radius * radius)));
    float longitude = angleOf(vec2(limb + 0.003, q.x / radius));
    float cloud = 3.0 * longitude + 5.0 * t + 6.9 * q.y;
    float latitude = q.y + 0.031 * sin(cloud) + 0.058 * limb + 0.009 * sin(4.0 * cloud + 31.0 * q.y);
    float band = 17.0 * latitude + 1.21 * sin(7.4 * latitude + 0.38 * sin(cloud));
    float lit = smoothstep(-0.06, 0.631, q.x + 0.346 * limb);
    // Curl the cloud belts into the eye of a long-lived anticyclone.
    vec2 vortex = vec2(sin(longitude + t) * 0.72, 2.11 * (latitude - 0.148));
    float vortexR = length(vortex);
    vec2 cloudUV = rot(vortex, 3.27 * bell(4.13 * vortexR));
    float stormField = relief(cloudUV * vec2(6.2, 17.1));
    float vortices = relief(vec2(14.71 * cloudUV.x + stormField, 42.13 * cloudUV.y + 1.74 * stormField));
    band += 0.74 * stormField + 0.58 * vortices;
    col += pigment(0.024 + 0.088 * cos(band)) * disc * (0.136 + 0.87 * lit) * (0.28 + 0.89 * pulse(band) + 0.19 * pulse(6.0 * band));
    col += pigment(0.471) * (0.091 + 0.67 * bell(16.2 * (r - radius))) * (1.0 - disc);
    col += neon(r - radius, 0.0062, 0.132) * (0.39 + lit);
    col += sunlit * disc * lit * ((0.26 + stormField) * vortices + 0.82 * bell((vortexR - 0.171) * 24.0));
    col += coldSky * disc * (0.18 + 0.41 * lit) * bell(15.47 * (vortices - 0.694));
    vec2 ellipse = q * vec2(1.0, 4.1 - mid + 0.91 * sin(2.0 * t));
    float orbit = length(ellipse) - 1.228;
    float path = angleOf(ellipse);
    float debris = 0.14 + 0.67 * pulse(71.0 * path - 19.0 * t + 4.0 * mid) + 0.42 * pulse(37.0 * path - 11.0 * t);
    float cover = 1.0 - disc * smoothstep(-0.04, 0.04, q.y);
    float umbra = bell(21.0 * (q.y + 0.116 + 0.18 * limb));
    col *= 1.0 - 0.71 * disc * umbra;
    float glacier = grit(rot(ellipse, 2.0 * t) * 26.9);
    float ice = bell(7.81 * orbit) * (0.35 + 0.58 * cos(70.0 * orbit)) * (0.42 + glacier);
    col += sunlit * cover * max(0.0, ice) * (0.57 + 0.67 * debris);
    col += debris * cover * enamel(orbit, 0.137, 0.114, 3.0 * path - 5.0 * t);
    col += cover * neon(orbit - 0.21, 0.007, 0.436) * (0.23 + 0.77 * pulse(6.0 * path + 5.0 * t));
    // Tumbled ice and silicate fragments share the ring plane.
    // The half orbit and the full ring both repeat the same facet sequence.
    float shardTick = path * 48.0 / TAU - 24.0 * t / TAU;
    float shardID = floor(shardTick + 0.5);
    float facetSeed = sin(TAU * fract(0.375 * shardID));
    float axial = fract(shardTick + 0.5) - 0.5;
    vec2 fragmentUV = rot(vec2(axial * 0.197, orbit - 0.29 - 0.116 * facetSeed), 2.0 * t + 1.97 * facetSeed);
    float rockD = max(abs(fragmentUV.x), 0.31 * abs(fragmentUV.y) + 0.37 * abs(fragmentUV.x)) - 0.021 - 0.011 * facetSeed;
    vec3 dustLight = sunlit * (0.078 + 0.331 * step(fragmentUV.x, 0.0)) + coldSky * bell(174.2 * rockD);
    col = mix(col, dustLight, cover * (1.0 - smoothstep(-0.007, 0.007, rockD)));
    vec2 satellite = ellipse - 1.41 * vec2(cos(3.0 * t), sin(3.0 * t));
    float rock = length(satellite * vec2(1.0, 1.0 / (4.1 - mid + 0.91 * sin(2.0 * t)))) - 0.079;
    col *= 1.0 - cover * (1.0 - smoothstep(-0.012, 0.0, rock));
    col += neon(rock, 0.009, 0.448) * cover;

    // Progressively faster ridges pass in front of one another.
    for (int i = 0; i < 3; i++) {
        float k = float(i);
        float x = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        vec2 torus = vec2(cos(x), sin(x));
        vec2 rockPos = (2.21 + 0.32 * k) * torus + vec2(13.73 * k, 7.31 * k);
        float slope = relief(rockPos) - 0.564;
        float chips = grit(rockPos * 11.67);
        float bluff = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        float hill = (0.56 + 0.103 * bass) * slope + 0.153 * bluff + (chips - 0.5) * 0.034;
        float d = p.y + 0.426 + k * 0.157 - 0.84 * hill - 0.118 * bluff;
        vec2 faceUV = rockPos * 3.07 + vec2(5.3, -11.4) * p.y;
        float rock = relief(faceUV);
        float facetsLit = grit(rockPos * 19.07 + vec2(p.y * 27.4));
        float facet = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        float density = 1.0 / (1.0 + k * k * 0.81);
        float slopeFacing = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        float litRock = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        vec3 crust = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Broken basalt fins interrupt the advancing ridge.
        float basaltGrid = x * 11.0 / TAU + p.y * 0.42;
        float basaltID = floor(basaltGrid + 0.5);
        float shard = fract(basaltGrid + 0.5) - 0.5;
        float column = 0.023 + (k * 0.034 + 0.081) * pulse(basaltID * TAU * 4.0 / 11.0 + k);
        float basalt = max(abs(shard) - 0.27 + 0.66 * d, d - column + abs(shard + 0.07) * 0.53);
        float veins = bell(93.0 * (shard + 0.076 + 0.04 * rock));
        vec3 facets = crust * (0.37 + 0.62 * step(shard, -0.07)) + sunlit * (0.91 * veins + 0.489 * bell(113.0 * basalt)) * facet;
        col = mix(col, facets, 1.0 - smoothstep(-0.007, 0.003, basalt));
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }

    // Sulphur pools separate the terraces. Reflections break against the cooling crust.
    float coast = p.y + 0.651 - 0.033 * sin(3.17 * p.x + t) - 0.073 * wisps;
    float poolDepth = 1.0 / (0.29 + max(-coast, 0.0));
    vec2 sulphur = vec2(3.57 * p.x * poolDepth + 0.81 * cos(t), 5.73 * poolDepth + 0.49 * sin(t));
    float lava = relief(sulphur);
    float cooling = relief(sulphur * vec2(2.71, 1.73) + vec2(lava * 2.7));
    float split = bell(21.11 * (0.71 * lava + 0.29 * cooling - 0.51));
    float reflected = bell(3.06 * (moon.x + 0.41 * lava - 0.19));
    vec3 mirage = coldSky * (0.063 + 0.26 * cooling) + sunlit * (0.047 + 1.16 * reflected) * (0.24 + 0.78 * lava);
    mirage += pigment(0.961) * split * (0.41 + 1.07 * reflected);
    float slag = smoothstep(0.19, 0.43, -coast) * smoothstep(0.36, 0.58, lava);
    mirage = mix(mirage, coldSky * (0.021 + 0.074 * cooling) + sunlit * split, slag);
    col = mix(col, mirage, 1.0 - smoothstep(-0.021, 0.01, coast));
    col += sunlit * bell(39.1 * coast) * (0.156 + 0.56 * lava);

    // The cool side of each broken plate falls into silhouette above the lava.
    float travel = 0.31 * sin(t) + 0.046 * sin(2.0 * t);
    vec2 plateUV = vec2((p.x + travel) * 3.17 + 2.71 * p.y, 5.73 * p.y);
    float stoneGrain = relief(4.1 * plateUV);
    float vent = fract(plateUV.x + 0.14 * stoneGrain + 0.5) - 0.5;
    float capY = p.y + 1.083 - 0.207 * smoothstep(0.41, 1.79, abs(p.x)) + 0.11 * vent + 0.191 * (stoneGrain - 0.51);
    float ledge = max(capY, 0.083 * (abs(vent) - 0.487));
    vec3 basalt = coldSky * (0.013 + 0.076 * stoneGrain) * (0.48 + 0.49 * step(0.0, vent));
    basalt += pigment(0.969) * (0.19 + 0.861 * cooling) * bell(112.17 * capY);
    col = mix(col, basalt, 1.0 - smoothstep(-0.006, 0.003, ledge));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
