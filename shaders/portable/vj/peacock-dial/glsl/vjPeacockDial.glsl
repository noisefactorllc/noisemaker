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

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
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

    // The span breathes at the base and the tips ripple through the opening fan.
    vec2 origin = p + vec2(0.126 * sin(2.0 * t), 0.564 + 0.043 * cos(4.0 * t));
    float azimuth = angleOf(vec2(origin.y, origin.x));
    float radius = length(origin * vec2(0.83, 1.0));
    float bow = 0.79 + 0.22 * sin(3.0 * t) + 0.13 * bass;
    float spread = azimuth / bow + 0.091 * sin(5.0 * t - 4.3 * radius + 3.0 * azimuth + mid);
    float fan = (1.0 - smoothstep(1.57, 1.71, abs(spread))) * smoothstep(-0.27, 0.02, origin.y);
    float sector = floor(spread * 3.89 + 0.5);
    float wave = 4.0 * t - 1.19 * sector + mid;
    float plume = 0.932 + 0.126 * sin(wave) + 0.061 * bass;
    vec2 v = vec2(radius - plume, cell(spread * 3.89) * radius * 0.258);
    float shell = length((v + vec2(0.122, 0.0)) * vec2(0.265, 1.09)) - 0.13;
    float inside = 1.0 - smoothstep(-0.021, 0.0, shell);
    float quill = segment(v, vec2(-0.934, 0.0), vec2(0.122, 0.0));
    float barb = cell(22.0 * v.x - 18.0 * abs(v.y) + 0.23 * sin(wave + 12.0 * v.x));
    float gloss = pulse(14.0 * v.x + wave);
    col += pigment(0.107 + 0.109 * gloss) * (0.16 + 0.77 * gloss) * inside;
    col += neon(quill, 0.005, 0.055) * 0.59 + neon(barb, 0.046, 0.24) * inside * (0.42 + 0.82 * treble);
    col += neon(shell, 0.005, -0.094) * (0.23 + gloss);
    vec2 lens = v - vec2(0.099, 0.0);
    float iris = length(lens) * 1.09;
    float spoke = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    float pupil = 0.026 + 0.022 * gloss + 0.012 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2(0.016, 0.033)));

    float wisps = relief(vec2(14.3 * v.x, 37.6 * v.y));
    float barbule = bell(7.91 * cell(36.0 * v.x - 24.1 * abs(v.y) + 0.27 * wisps));
    col += pigment(0.763 + 0.13 * gloss) * (0.191 + 0.68 * barbule) * (wisps + 0.3 * gloss) * inside * smoothstep(0.098, 0.158, iris);

    col *= fan * smoothstep(0.23, 0.33, radius);
    vec2 pollenUV = p * vec2(2.41, 1.69) + vec2(0.38 * sin(t), 0.29 * cos(t));
    float pollen = relief(pollenUV);
    float sunSpot = relief(vec2(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    float leafDust = grit(pollenUV * 13.7 + vec2(0.47 * sin(t), 1.33 * cos(t)));
    vec3 honey = mix(pigment(0.826), vec3(1.0, 0.91, 0.79), 0.147);
    vec3 forest = mix(pigment(0.291), vec3(0.83, 0.94, 1.0), 0.093);
    vec3 canopy = vec3(0.0);

    // A brocade of overlapping scallops hangs behind the live plumage.
    vec2 velvetUV = p * vec2(1.52, 2.13) + vec2(0.28 * sin(t), 0.11 * cos(t));
    float pleating = 7.1 * velvetUV.x + 0.57 * cos(2.13 * velvetUV.y - t);
    float pleat = pulse(pleating + 0.19 * sin(2.0 * pleating));
    velvetUV += vec2(0.037 * sin(pleating), 0.084 * cos(pleating));
    vec3 silk = pigment(0.44) * (0.047 + 0.314 * pleat) * (0.341 + pollen);
    for (int row = 0; row < 2; row++) {
        float rank = float(row);
        vec2 panel = velvetUV + vec2(rank * 0.5);
        vec2 arch = vec2(cell(panel.x), cell(panel.y));
        float arc = length(arch);
        float angle = angleOf(arch);
        float scallop = arc - 0.383 + 0.052 * cos(7.0 * angle) + 0.02 * leafDust;
        float trim = bell(41.31 * scallop);
        float threadGold = bell(16.32 * cell(angle * 11.0 / TAU + 0.43 * cos(21.0 * arc)));
        float cut = bell(24.6 * (arc - 0.21));
        silk += (honey * (0.31 * trim + 0.22 * cut) + forest * 0.31 * threadGold * cut) * (0.27 + 0.93 * pleat);
    }
    canopy = silk + honey * 0.29 * ridge(cos(5.0 * azimuth + 2.0 * t)) * bell(1.8 * (radius - 1.29));

    col += canopy * (1.0 - 0.91 * fan * smoothstep(0.17, 0.36, radius) * (1.0 - smoothstep(1.13, 1.41, radius)));
    float ornament = length(origin) - 0.272;
    float enamelled = relief(origin * 23.74);
    float rosette = cell(azimuth * 11.0 / TAU + radius * 1.72 + 2.0 * t / TAU);
    float filigree = bell(13.4 * rosette) * (0.24 + enamelled);
    float oval = length(origin * vec2(1.03, 0.94));
    vec3 inlay = honey * (0.26 + filigree) + forest * (0.37 + 0.63 * enamelled);
    col = mix(col, inlay, 1.0 - smoothstep(0.167, 0.261, oval));
    float pearl = length(origin - vec2(0.019 * cos(3.0 * t), 0.04 * sin(2.0 * t)));
    col *= smoothstep(0.079, 0.119, pearl);
    col += enamel(pearl - 0.086, 0.014, 0.741, 4.0 * t) + vec3(1.17 * bell(74.13 * length(origin - vec2(0.018, 0.047))));
    col += enamel(ornament, 0.062, 0.14, 9.0 * azimuth + 6.0 * t);
    col += neon(ornament + 0.106, 0.014, 0.27) + pigment(0.25) * ridge(cos(13.0 * azimuth + 5.0 * t)) * bell(9.0 * ornament);
    float rays = ridge(cos(21.0 * azimuth - 2.0 * t + 2.7 * radius));
    col += pigment(0.2) * (0.096 + 0.163 * rays) * bell(2.9 * (radius - 0.83));

    // The smaller coverts ripple in front of the long tail feathers.
    float coverSpread = azimuth + 0.061 * sin(3.0 * t + 3.1 * radius);
    float fanCell = cell(coverSpread * 21.0 / TAU);
    float covert = length(vec2(fanCell * radius * 0.32, 0.38 * (radius - 0.43))) - 0.069;
    float filaments = bell(9.7 * cell(19.71 * radius + abs(fanCell) + 0.27 * sin(4.0 * t)));
    vec3 covertSkin = mix(honey, forest, 0.48 + 0.39 * cos(2.83 * coverSpread + 3.0 * t)) * (0.37 + 0.61 * filaments);
    covertSkin += honey * (0.37 + sunSpot) * bell(113.0 * covert);
    float coverts = smoothstep(0.29, 0.37, radius) * fan * (1.0 - smoothstep(-0.006, 0.004, covert));
    col = mix(col, covertSkin, coverts);
    vec2 pointer = vec2(cos(2.0 * t), sin(2.0 * t));
    float dial = segment(origin, -0.072 * pointer, 0.209 * pointer);
    col += honey * 1.78 * bell(136.0 * dial);

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
