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
    vec2 moon = p - vec2(0.317 * sin(t), 0.213 + 0.113 * cos(2.0 * t));
    float r = length(moon);
    float radius = 0.51 + 0.066 * bass;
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
    vec2 stratus = vec2(2.1 * windPos.x + 0.71 * windPos.y, 5.2 * windPos.y + 0.97 * sin(3.9 * windPos.x + t));
    float vapour = relief(stratus + vec2(0.71 * sin(t), 0.97 * cos(t)));
    float wisps = relief(stratus * vec2(3.76, 3.18) + vec2(vapour, 3.9 * vapour));
    float billows = 0.72 * vapour + 0.28 * wisps;
    float threadLight = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    float lightReach = bell(length(moon) * 1.34);
    float thinAir = bell(2.29 * (windPos.y - 0.186));
    vec3 coldSky = mix(pigment(0.126), vec3(0.96, 0.94, 0.93), 0.096);
    vec3 sunlit = mix(pigment(0.544), vec3(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;

    // A hot prominence sweeps around the cool rim as the shadow crosses it.
    float ring = r - radius;
    float flare = ridge(cos(a - 3.0 * t - 1.8 * mid));
    float storm = 11.0 * a + 28.0 * ring - 7.0 * t + 1.68 * sin(4.0 * a + 2.0 * t);
    float corona = ridge(sin(53.0 * a + 2.0 * sin(storm) + 4.0 * t));
    float plume = ring - (0.021 + 0.093 * pulse(storm)) * (0.45 + flare + 0.21 * mid);
    col += pigment(0.044) * (0.43 + 1.17 * corona + 0.44 * sin(storm)) * exp(-abs(ring) * (6.4 - 2.0 * mid));
    col += pigment(0.522) * (0.21 + 2.31 * flare) * bell(34.0 * plume);
    col += vec3(4.6 * flare * bell(37.0 * ring));
    float eclipse = length(moon - vec2(0.037 * sin(3.0 * t), 0.027 * cos(3.0 * t))) - radius;
    col *= smoothstep(-0.01, 0.0, eclipse);
    col += neon(eclipse, 0.0084, 0.075) * (0.76 + 2.0 * flare);
    float terminator = relief(rot(moon, -t) * 9.2);
    float dustBand = bell(21.0 * (eclipse + 0.078)) * terminator;
    col += coldSky * dustBand * (0.114 + 0.55 * flare);
    col += sunlit * (2.1 * flare + 0.196) * threadLight * bell(ring * 3.7);
    col += coldSky * (0.188 * wisps + 0.21 * threadLight) * bell(6.7 * (p.y + 0.008));

    // A segmented armillary crosses the eclipsed rim. Small instruments ride the track.
    vec2 tilt = rot(moon, 0.71 + 0.18 * sin(2.0 * t));
    vec2 band = tilt * vec2(0.927, 2.21 + 0.39 * cos(t));
    float path = angleOf(band);
    float orbit = length(band) - 0.791;
    float panel = fract(path * 27.0 / TAU - 12.0 * t / TAU + 0.5) - 0.5;
    float trackBeat = 0.5 + 0.5 * cos(9.0 * path - 4.0 * t);
    float tab = 0.059 + 0.066 * trackBeat;
    float bezel = max(abs(orbit) - tab, 0.172 * (abs(panel) - 0.417));
    float core = min(bezel, abs(orbit + 0.061) - 0.023);
    float foreground = 1.0 - smoothstep(-0.043, 0.031, tilt.y) * (1.0 - smoothstep(-0.013, 0.0, eclipse));
    float metal = relief(11.7 * band);
    vec3 iron = coldSky * (0.041 + 0.243 * metal) + sunlit * bell(136.1 * bezel) * (0.319 + 0.67 * flare);
    float notch = max(abs(orbit + 0.033) - 0.016, 0.113 * (abs(panel) - 0.19));
    float rivet = length(vec2(abs(panel) * 0.19 - 0.043, orbit - 0.041));
    iron *= 0.47 + 0.61 * smoothstep(-0.051, 0.023, orbit);
    iron += vec3(0.71, 0.87, 1.11) * bell(101.4 * notch) * (0.26 + 1.53 * trackBeat);
    iron += sunlit * (0.23 + metal) * bell(89.7 * rivet);
    col = mix(col, iron, foreground * (1.0 - smoothstep(-0.007, 0.004, core)));
    float marker = length(vec2(panel * 0.271, orbit));
    col += foreground * sunlit * bell(78.3 * marker) * (0.37 + 1.81 * pulse(3.0 * path + t));
    col += foreground * coldSky * bell(114.1 * (orbit - 0.09)) * (0.331 + 0.741 * metal);

    // Progressively faster ridges pass in front of one another.
    for (int i = 0; i < 5; i++) {
        float k = float(i);
        float x = p.x * (1.81 + k * 0.337) + 3.14 * k + (1.0 + floor(0.5 * k)) * t + 0.171 * k * sin(t);
        vec2 torus = vec2(cos(x), sin(x));
        vec2 rockPos = (2.21 + 0.32 * k) * torus + vec2(13.73 * k, 7.31 * k);
        float slope = relief(rockPos) - 0.564;
        float chips = grit(rockPos * 11.67);
        float bluff = smoothstep(0.57, 1.93, abs(p.x + 0.132 * sin(t + k)));
        float hill = (0.57 + 0.103 * bass) * slope + 0.15 * bluff + (chips - 0.5) * 0.034;
        float d = p.y + 0.171 + k * 0.175 - hill;
        vec2 faceUV = rockPos * 3.07 + vec2(5.3, -11.4) * p.y;
        float rock = relief(faceUV);
        float facetsLit = grit(rockPos * 19.07 + vec2(p.y * 27.4));
        float facet = smoothstep(0.248, 0.79, rock + (facetsLit - 0.55) * 0.47);
        float density = 1.0 / (1.0 + k * k * 0.81);
        float slopeFacing = max(0.0, (grit(rockPos + 0.161 * clamp(moon.x * 3.7, -1.0, 1.0) * vec2(torus.y, -torus.x)) - grit(rockPos)) * 3.94);
        float litRock = (0.087 + slopeFacing) * (0.27 + 1.51 * facet) * (0.21 + 0.467 * lightReach);
        vec3 crust = coldSky * (0.055 * rock + 0.35 * density) + sunlit * (litRock * (0.16 + bell(13.3 * d)) + 0.139 * density);
        crust += mix(coldSky, sunlit, 0.44) * bell(11.3 * (d + 0.182)) * (0.51 + wisps) * density;
        // Bronze obelisks interrupt the silhouettes. Their inscriptions catch the flare.
        float lanternGrid = 9.0 * x / TAU;
        float obeliskID = floor(lanternGrid + 0.5);
        float obelisk = fract(lanternGrid + 0.5) - 0.5;
        float spire = ridge(cos(obeliskID * TAU * 4.0 / 9.0 + 4.7 * k));
        float towerTop = 0.096 + 0.27 * spire;
        float needle = max(abs(obelisk) - 0.072 + p.y * 0.045, d - towerTop + 0.78 * abs(obelisk));
        float flute = bell(37.0 * (obelisk - 0.033 * clamp(moon.x * 3.7, -1.0, 1.0)));
        float rune = ridge(cos(143.0 * p.y + 0.8 * cos(4.0 * t))) * flute;
        vec3 monument = crust * (0.43 + 1.8 * flute) + sunlit * spire * (rune + 3.7 * bell(157.0 * (d - towerTop + 0.092)));
        col = mix(col, monument, smoothstep(0.11, 0.63, spire) * (1.0 - smoothstep(-0.005, 0.005, needle)));
        col = mix(crust, col, smoothstep(-0.009, 0.006, d));
        col += sunlit * bell(93.0 * d) * (0.143 + 0.419 * lightReach) * (0.17 + facet + 0.46 * treble);
        col += coldSky * bell(21.1 * d) * (0.111 + 0.198 * density) * (0.32 + wisps);
    }

    // A rocky lip and antennae below the observatory clip the nearest pass.
    float bluffUV = p.x + 0.44 * cos(t);
    float basalt = relief(vec2(bluffUV * 4.61, p.y * 9.61));
    float valley = p.y + 1.047 - 0.137 * abs(p.x) - 0.31 * (basalt - 0.41);
    float antennaUV = fract(3.79 * bluffUV + 0.5) - 0.5;
    float mast = max(abs(antennaUV) - 0.021, valley - 0.114);
    vec3 lip = coldSky * (0.013 + 0.073 * basalt) + sunlit * (0.26 + basalt) * bell(166.11 * valley);
    col = mix(col, lip, 1.0 - smoothstep(-0.013, 0.003, min(valley, mast)));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
