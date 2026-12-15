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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
}

vec2 fold(vec2 v, float count) {
    float a = cell(angleOf(v) * count / TAU) * TAU / count;
    return length(v) * vec2(cos(a), abs(sin(a)));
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

    float theta = angleOf(p);
    float sun = length(p);
    float star = sun - 0.315 - 0.28 * ridge(cos(6.0 * theta + 6.0 * t));
    float dark = ridge(cos(11.0 * sun - 6.0 * theta - 8.0 * t));
    col = pigment(0.872) * (0.186 + 0.49 * dark) * bell(2.21 * (sun - 1.07));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = angleOf(p);
    float spiralFlow = -2.49 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(3.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.183), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.681), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.35 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Feathered eddies and a train of down mark the wake of each orbit.
    float gyre = 3.0 * (theta + t) - 3.76 * radial + 0.27 * sin(6.0 * theta + 3.0 * t);
    float vane = ridge(cos(gyre));
    float spray = cell(8.0 * radial + 0.54 * sin(gyre + 0.871 * soot) - 6.0 * t / TAU);
    float wake = smoothstep(0.53, 1.39, sun);
    col *= 1.0 - 0.57 * wake;
    col += indigo * (vane + 0.17) * (0.137 + 0.86 * bell(11.7 * spray)) * wake * (0.41 + patina);
    for (int featherIndex = 0; featherIndex < 2; featherIndex++) {
        float row = float(featherIndex);
        float u = 2.24 * sun - (2.0 + row) * t / TAU;
        float flutter = sin(4.0 * t + row * 1.44 + sun * 11.21);
        vec2 downUV = vec2(cell(u), cell((gyre + row * 2.71) / TAU + 0.051 * flutter));
        downUV = rot(downUV, 0.063 * flutter + 0.13 * row);
        float feather = length(downUV * vec2(0.24, 1.23)) - 0.068;
        float quill = bell(114.21 * downUV.y);
        float barbs = pulse(73.17 * downUV.x + 127.32 * abs(downUV.y));
        vec3 down = mix(indigo, bronze, 0.31 + 0.31 * flutter) * (0.344 + 0.94 * barbs + 1.24 * quill);
        col = mix(col, down, wake * (1.0 - smoothstep(-0.019, 0.002, feather)));
    }

    float divide = pulse(3.0 * t + 2.67);
    col += neon(star, 0.016, 0.21) * (1.0 - divide);
    col += pigment(0.134) * (0.38 + 1.65 * divide) * bell(5.9 * sun);
    float beat = 0.47 * sin(2.0 * t) + 0.74 * mid;
    float breath = sin(4.0 * t) * 0.06 + 0.107 * bass;
    vec2 orbit = rot(p, t + 0.63 * beat) * (1.038 + 0.093 * divide);
    vec2 sector = fold(orbit, 3.0);
    float wave = 0.207 * divide + 0.064 * bass;
    // The three creatures pull separate tails of glitter through the chamber.
    vec2 trail = fold(rot(orbit, -0.81 * sun + 0.227 * sin(3.0 * t)), 3.0);
    float filament = cell(8.17 * trail.y + 0.11 * sin(27.0 * sun - 8.0 * t));
    float auric = bell(15.0 * filament) * (0.14 + 0.89 * patina);
    float braid = bell(5.74 * (trail.y - 0.124 - 0.48 * (sun - 0.68)));
    col += (bronze * auric + indigo * (0.19 + 0.68 * fume)) * braid * smoothstep(0.49, 0.96, sun);
    float dart = length(vec2(cell(trail.x * 3.2 - 5.0 * t / TAU), 2.3 * (trail.y - 0.28)));
    col += bronze * 1.47 * bell(27.0 * dart);
    vec2 v = sector - vec2(0.347 + wave, 0.093 + 0.078 * breath);
    vec2 wing = rot(sector - vec2(0.45 + wave, 0.197), -0.719 - 0.411 * sin(7.0 * t));
    float span = length((wing - vec2(0.145, 0.0)) * vec2(0.53, 1.0)) - 0.126;
    float plume = cell(17.0 * wing.x - 5.18 * wing.y + 0.31 * sin(11.0 * wing.x - 4.0 * t));
    col += (neon(span, 0.008, 0.63) + pigment(0.59) * (0.46 + bell(7.0 * plume)) * (1.0 - smoothstep(-0.012, 0.0, span))) * smoothstep(0.06, 0.43, divide);
    vec2 pinion = rot(wing - vec2(0.127, -0.076), 0.42 + 0.14 * sin(7.0 * t));
    float blade = length((pinion - vec2(0.134, 0.0)) * vec2(0.47, 1.0)) - 0.086;
    float flutes = cell(11.74 * pinion.x + 5.39 * abs(pinion.y) - 2.0 * t / TAU);
    col += (0.39 + divide * 0.61) * (indigo * (0.19 + bell(9.3 * flutes)) * (1.0 - smoothstep(-0.014, 0.002, blade)) + bronze * bell(147.0 * blade));
    // Primary feather tips emerge as the paired wings unfold.
    float featherUV = wing.y * 17.3 + 0.71 * wing.x + 0.263 * sin(8.63 * wing.x + 4.0 * t);
    float lengthUV = wing.x - 0.397 + 3.17 * wing.y * wing.y + 0.11 * abs(cell(featherUV));
    float fletching = max(abs(cell(featherUV)) - 0.371, max(lengthUV, 0.161 - wing.x));
    float plumeLight = smoothstep(0.014, 0.117, wing.x) * (1.0 - smoothstep(0.093, 0.166, abs(wing.y)));
    col += bronze * (0.41 + 0.73 * pulse(11.73 * wing.x + 3.0 * t)) * plumeLight * (1.0 - smoothstep(-0.014, 0.001, fletching));
    float shell = max(length(v) - 0.291 - 0.23 * breath, 0.069 - length(v - vec2(0.093, 0.149)));
    float a = angleOf(v);
    float r = length(v);
    float texturePhase = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    float lace = cell(6.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    float lit = pulse(9.0 * a + t + 3.0 * r);
    vec3 skin = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    float jewel = relief(23.2 * v);
    float rimLight = smoothstep(0.18, 0.93, jewel) * ridge(cos(3.0 * a - 2.0 * t + 8.3 * r));
    skin += bronze * (0.123 + 1.39 * rimLight) * (0.41 + jewel);
    skin += indigo * (0.083 + 0.53 * jewel) * bell(43.0 * (shell + 0.066));
    col *= smoothstep(-0.013, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    float edge = length(v) - 0.291 - 0.23 * breath;
    col += 0.43 * neon(edge - 0.054, 0.008, 0.35) * pulse(3.0 * a + t);
    col += neon(segment(sector, vec2(0.171, 0.0), vec2(0.38, 0.08)), 0.012, 0.19);
    float cheek = length(vec2(v.x + 0.084, v.y * 1.13));
    float fluffy = bell(11.7 * cell(7.1 * cheek + 0.136 * sin(41.0 * a)));
    col += bronze * (0.19 + 0.71 * fluffy) * bell(43.6 * (cheek - 0.163)) * (1.0 - smoothstep(-0.019, 0.003, shell));
    float pupilOrb = length(v - vec2(0.093, 0.149));
    col += pigment(0.62) * 1.34 * bell(19.1 * pupilOrb);
    col += vec3(1.61 * bell(67.0 * length(v - vec2(0.101, 0.138))));
    float tear = length(vec2(v.x - 0.117, v.y + 0.141));
    col += enamel(tear - 0.047, 0.009, 0.19, 2.0 * t) + indigo * bell(29.3 * tear);
    vec2 lens = v + vec2(0.092, 0.008);
    float iris = length(lens) * 1.31;
    float spoke = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    float pupil = 0.033 + 0.029 * bass;
    float eyelid = ridge(ridge(cos(4.0 * t + 3.0 * theta + 3.0 * t)));
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col *= 1.0 - 0.71 * eyelid * (1.0 - smoothstep(0.065, 0.097, iris));
    col += vec3(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2(0.016, 0.033)));
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
