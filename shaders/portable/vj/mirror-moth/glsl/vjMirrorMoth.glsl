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

    // Drift through a field of silk. Wing coordinates follow the projected hinge.
    float stream = p.y + 0.23 * sin(2.9 * p.x - 2.0 * t) + 0.2 * cos(4.1 * p.x + t);
    float silk = cell(4.2 * stream + 0.16 * sin(3.5 * stream + p.x - t));
    col = (pigment(0.22) * (0.023 + 0.14 * bell(2.6 * stream)) + pigment(0.73) * bell(4.4 * (stream - 0.43)) * (0.249 + 0.58 * bell(11.0 * silk)));
    vec2 pollenUV = p * vec2(2.41, 1.69) + vec2(0.38 * sin(t), 0.29 * cos(t));
    float pollen = relief(pollenUV);
    float sunSpot = relief(vec2(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    float leafDust = grit(pollenUV * 13.7 + vec2(0.47 * sin(t), 1.33 * cos(t)));
    vec3 honey = mix(pigment(0.137), vec3(1.0, 0.91, 0.79), 0.147);
    vec3 forest = mix(pigment(0.648), vec3(0.83, 0.94, 1.0), 0.093);
    vec3 canopy = forest * (0.076 + 0.58 * pollen * pollen);
    canopy += honey * (sunSpot * sunSpot + 1.86 * smoothstep(0.84, 0.97, leafDust)) * (0.117 + pollen);
    // Swelling leaves overlap in the backlit canopy.
    for (int leafIndex = 0; leafIndex < 3; leafIndex++) {
        float rank = float(leafIndex);
        float bank = 0.071 + 0.058 * rank;
        float swivel = -0.291 + 0.169 * sin(rank * 4.29 + t) + 0.079 * sin(t + rank);
        vec2 spray = p + bank * vec2(sin(t + rank), 0.44 * cos(t));
        spray = cos(swivel) * spray + sin(swivel) * vec2(-spray.y, spray.x);
        float row = spray.x * (3.7 - 0.61 * rank) + 7.13 * rank + 0.13 * sin(3.74 * spray.y + t + rank);
        float stalk = cell(row);
        float variety = sin(floor(row + 0.5) * 13.91 + rank);
        float grow = (spray.y + 1.34) / (1.69 + 0.79 * variety + 0.34 * cos(2.0 * t + variety));
        float ear = cell(4.92 * grow - 0.59 * abs(stalk) + 0.19 * variety * sign(stalk));
        float blade = length(vec2((abs(stalk) - 0.209) * 0.78, ear * 1.53)) - 0.176;
        float skinD = min(blade, abs(stalk) - 0.021);
        float skinCover = (1.0 - smoothstep(-0.019, 0.016, skinD)) * (1.0 - smoothstep(0.949, 1.04, grow));
        float venation = bell(17.5 * cell(34.0 * grow - 3.61 * abs(stalk) - 2.37 * abs(ear)));
        float glint = ridge(cos(9.73 * stalk + 4.23 * ear - 2.47 * variety + t));
        vec3 frond = forest * (0.133 + 0.24 * venation + 0.38 * glint + bell(43.2 * ear) * 0.16);
        frond += honey * bell(48.67 * skinD) * (0.137 + 0.78 * glint);
        float nectar = length(vec2(stalk, 4.27 * (grow - 0.903)));
        frond += honey * (0.41 + 1.64 * glint) * bell(9.67 * nectar);
        float hazeLeaf = 1.0 / (1.0 + 0.28 * rank * rank);
        frond *= (0.57 + sunSpot) * (0.137 + 0.76 * hazeLeaf);
        canopy = mix(canopy, frond, 0.83 * skinCover);
    }
    float rayLight = bell(3.11 * (p.y - 0.667 - 0.26 * p.x)) * smoothstep(0.268, 0.801, sunSpot);
    canopy += honey * rayLight * (0.22 + pollen);
    col += canopy;
    // Moonlit honesty pods turn translucent along the screen edges.
    for (int bough = 0; bough < 3; bough++) {
        float m = float(bough);
        vec2 petal = p - vec2(0.19 * sin(t) + 1.36 * cos(3.51 * m + 0.41), 0.62 * cos(4.19 * m) - 0.11 * sin(t + m));
        float turn = angleOf(petal) + 0.147 * cos(t + m);
        float cycle = 5.0 * turn + 0.69 * sin(3.0 * turn - 2.0 * t);
        float size = length(petal);
        float radius = 0.213 + 0.169 * pulse(cycle) - 0.016 * m;
        float veinsLeaf = ridge(cos(17.0 * cycle + 2.17 * sin(13.0 * size)));
        float petalShell = size - radius + 0.031 * leafDust;
        float flesh = smoothstep(-0.24, -0.016, petalShell);
        vec3 flower = mix(forest, honey, 0.41 * flesh) * (0.17 + 0.35 * flesh + 0.37 * veinsLeaf);
        flower += honey * (0.39 * bell(27.0 * (size - 0.092)) + 1.61 * bell(83.1 * size));
        col = mix(col, flower, 0.81 * (1.0 - smoothstep(-0.01, 0.011, petalShell)));
        col += honey * bell(144.0 * petalShell) * (0.31 + 0.42 * sunSpot);
    }
    col *= 0.74 + 0.22 * sunSpot;
    float stroke = 9.0 * t + 0.57 * sin(3.0 * t);
    vec2 bodySpace = rot(p - vec2(0.23 * sin(2.0 * t), 0.11 * cos(3.0 * t) - 0.042 * sin(stroke)), 0.14 * sin(2.0 * t + 1.4));
    vec2 q = vec2(abs(bodySpace.x), bodySpace.y);
    float spread = 0.26 + 0.67 * pulse(stroke - 0.62 * q.x) + 0.12 * bass;
    float flap = 0.16 + (1.03 - 0.17 * bass) * (1.0 - spread);
    vec2 wing = rot(q - vec2(0.054, 0.032), -0.17 - 0.21 * sin(stroke - 0.72 * q.x) - 0.11 * mid);
    wing = vec2(wing.x / (cos(flap) * (0.76 + 0.28 * spread)), wing.y);
    wing -= vec2(0.0, 0.13 * wing.x * sin(stroke + 0.43 - wing.x));
    vec2 v = wing - vec2(0.625, 0.033);
    float a = angleOf(v);
    float fore = length(vec2(v.x, 1.58 * (v.y - 0.21 * v.x))) - 0.634 - 0.062 * cos(3.0 * a) - 0.029 * sin(7.0 * a);
    vec2 lower = wing - vec2(0.45, -0.37 + 0.082 * sin(stroke - 1.26));
    float hind = length(lower * vec2(1.0, 1.24)) - 0.42 + 0.032 * cos(8.0 * angleOf(lower));
    float shell = max(min(fore, hind), -wing.x);
    float inside = 1.0 - smoothstep(-0.012, 0.0, shell);
    float veins = cell(2.74 * angleOf(wing) + 0.26 * sin(7.0 * wing.x + 3.2 * wing.y));
    float scales = cell(31.0 * length(wing) + 0.42 * cos(TAU * veins));
    float shine = ridge(cos(4.9 * wing.x + 3.0 * wing.y - 2.4 * spread + 3.0 * t));
    vec3 wingColor = pigment(0.08 + 0.12 * sin(2.0 * a) + 0.22 * shine) * (0.21 + 0.89 * spread + 0.82 * shine);
    wingColor *= (1.0 - 0.93 * bell(18.0 * veins)) * (0.64 + (0.47 + 0.62 * treble) * bell(6.0 * scales));
    wingColor += pigment(0.63) * (0.15 + 0.5 * spread) * bell((shell + 0.077) * 33.0);
    float powder = relief(wing * vec2(38.63, 24.17));
    float stripe = bell(18.6 * cell(length(v) * 4.7 + 0.66 * veins + 0.12 * powder));
    float brilliant = smoothstep(0.66, 0.876, powder) * (0.31 + 1.16 * shine);
    wingColor *= 0.49 + 0.87 * powder;
    wingColor += honey * (brilliant + stripe * (0.23 + 0.64 * spread));
    wingColor += pigment(0.421) * 0.82 * bell(21.36 * (hind + 0.123));
    col *= 1.0 - 0.41 * bell(7.61 * shell);
    // Rust and charcoal bands separate scales from the pale pearl spots.
    float rimChord = cell(angleOf(wing) * 6.37 + 0.31 * length(wing));
    float spot = length(vec2(rimChord * 0.144, shell + 0.058));
    float fleck = 1.0 - smoothstep(0.013, 0.024, spot);
    wingColor *= 0.19 + 0.81 * smoothstep(0.068, 0.143, -shell);
    wingColor += (honey + vec3(0.94, 0.83, 0.63)) * fleck * (0.36 + 0.77 * spread);
    float subEye = length((lower + vec2(0.064, 0.061)) * vec2(1.21, 0.91));
    wingColor *= smoothstep(0.057, 0.102, subEye);
    wingColor += forest * 1.31 * bell(83.2 * (subEye - 0.089)) + honey * bell(127.1 * (subEye - 0.133));
    col = mix(col, wingColor, inside);
    col += enamel(shell, 0.012, 0.16, 5.0 * a - 4.0 * t);
    vec2 lens = (v - vec2(0.14, 0.055)) * vec2(0.83, 1.0);
    float iris = length(lens);
    col *= smoothstep(0.123, 0.18, iris);
    col += pigment(0.48) * bell((iris - 0.116) * 34.0) * (0.59 + 1.63 * pulse(18.0 * angleOf(lens) - 2.0 * t));
    col += neon(iris - 0.168, 0.006, 0.17) + vec3(1.68 * bell(62.0 * length(lens - vec2(0.023, 0.044))));
    float body = length(vec2(q.x, 0.194 * q.y)) - 0.097 + 0.009 * sin(48.0 * q.y);
    col *= smoothstep(-0.023, 0.0, body);
    col += enamel(body, 0.012, 0.08, t + 8.0 * q.y) + pigment(0.35) * bell(34.0 * q.x) * bell(3.6 * q.y);
    float velvet = grit(q * vec2(38.6, 62.1));
    float fur = bell(31.47 * (q.x - 0.053 + 0.017 * velvet));
    col += honey * (0.12 + 0.96 * velvet) * fur * (1.0 - smoothstep(-0.018, 0.006, body));
    float head = length(q - vec2(0.0, 0.401));
    col += enamel(head - 0.071, 0.027, 0.111, stroke);
    col += vec3(1.31 * bell(73.24 * length(q - vec2(0.052, 0.432))));
    vec2 feeler = vec2(q.x, q.y + 1.24 * q.x * q.x);
    vec2 tip = vec2(0.35 + 0.068 * sin(5.0 * t), 0.81 + 0.033 * sin(stroke));
    col += neon(segment(feeler, vec2(0.0, 0.402), tip), 0.006, 0.18) + neon(length(feeler - tip), 0.018, 0.28);

    // Close leaves drift in front of the subject.
    for (int leafIndex = 3; leafIndex < 5; leafIndex++) {
        float rank = float(leafIndex);
        float bank = 0.071 + 0.058 * rank;
        float swivel = -0.291 + 0.169 * sin(rank * 4.29 + t) + 0.847 * sin(t + rank);
        vec2 spray = p + bank * vec2(sin(t + rank), 0.44 * cos(t));
        spray = cos(swivel) * spray + sin(swivel) * vec2(-spray.y, spray.x);
        float row = spray.x * (3.7 - 0.61 * rank) + 7.13 * rank + 0.13 * sin(3.74 * spray.y + t + rank);
        float stalk = cell(row);
        float variety = sin(floor(row + 0.5) * 13.91 + rank);
        float grow = (spray.y + 1.34) / (1.69 + 0.79 * variety + 0.34 * cos(2.0 * t + variety));
        float ear = cell(4.92 * grow - 0.59 * abs(stalk) + 0.19 * variety * sign(stalk));
        float blade = length(vec2((abs(stalk) - 0.209) * 0.78, ear * 1.53)) - 0.176;
        float skinD = min(blade, abs(stalk) - 0.021);
        float skinCover = (1.0 - smoothstep(-0.019, 0.016, skinD)) * (1.0 - smoothstep(0.949, 1.04, grow));
        float venation = bell(17.5 * cell(34.0 * grow - 3.61 * abs(stalk) - 2.37 * abs(ear)));
        float glint = ridge(cos(9.73 * stalk + 4.23 * ear - 2.47 * variety + t));
        vec3 frond = forest * (0.133 + 0.24 * venation + 0.38 * glint + bell(43.2 * ear) * 0.16);
        frond += honey * bell(48.67 * skinD) * (0.137 + 0.78 * glint);
        float nectar = length(vec2(stalk, 4.27 * (grow - 0.903)));
        frond += honey * (0.41 + 1.64 * glint) * bell(9.67 * nectar);
        float hazeLeaf = 1.0 / (1.0 + 0.28 * rank * rank);
        frond *= (0.57 + sunSpot) * (0.137 + 0.76 * hazeLeaf);
        col = mix(col, frond, skinCover * smoothstep(0.74, 1.33, length(p * vec2(0.82, 0.99))));
    }
    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
