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

    // The elytra rise from the shoulders. Thin hindwings beat behind them.
    float trunk = p.y + 0.148 * sin(3.0 * p.x + t);
    float leaf = abs(p.x) + 0.33 * cos(2.0 * trunk - t) + 0.114 * sin(6.0 * trunk + 2.0 * t);
    float veins = cell(2.52 * trunk - 1.79 * leaf - 2.0 * t / TAU);
    col = pigment(0.217 + 0.067 * cos(4.0 * leaf)) * (0.24 + 0.33 * bell(13.0 * veins)) * bell(2.7 * (leaf - 1.19));
    vec2 pollenUV = p * vec2(2.41, 1.69) + vec2(0.38 * sin(t), 0.29 * cos(t));
    float pollen = relief(pollenUV);
    float sunSpot = relief(vec2(6.37 * p.x + 1.59 * p.y + 0.67 * cos(t), 0.77 * p.y + pollen));
    float leafDust = grit(pollenUV * 13.7 + vec2(0.47 * sin(t), 1.33 * cos(t)));
    vec3 honey = mix(pigment(0.944), vec3(1.0, 0.91, 0.79), 0.147);
    vec3 forest = mix(pigment(0.364), vec3(0.83, 0.94, 1.0), 0.093);
    vec3 canopy = forest * (0.076 + 0.58 * pollen * pollen);
    canopy += honey * (sunSpot * sunSpot + 1.86 * smoothstep(0.84, 0.97, leafDust)) * (0.117 + pollen);
    // Swelling leaves overlap in the backlit canopy.
    for (int leafIndex = 0; leafIndex < 3; leafIndex++) {
        float rank = float(leafIndex);
        float bank = 0.071 + 0.058 * rank;
        float swivel = 0.538 + 0.169 * sin(rank * 4.29 + t) + 0.079 * sin(t + rank);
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
    float flight = pulse(3.0 * t - 1.83);
    float flutter = sin(16.0 * t + 0.48 * sin(3.0 * t));
    vec2 frame = rot(p - vec2(0.18 * cos(t), 0.073 * sin(3.0 * t)), 0.136 * sin(2.0 * t));
    vec2 q = vec2(abs(frame.x), frame.y);
    float breath = sin(4.0 * t) * 0.049 + 0.116 * bass;
    float beat = 0.082 + 0.927 * flight + 0.184 * mid;
    vec2 wing = rot(q - vec2(0.142, 0.237), 0.43 - 0.33 * flutter);
    wing = vec2(wing.x / (0.386 + 0.612 * flight), wing.y);
    float film = length((wing - vec2(0.659, 0.0)) * vec2(0.34, 1.06)) - 0.242;
    float fibre = cell(11.0 * wing.y - 1.48 * wing.x);
    col += flight * (neon(film, 0.011, 0.352) + (1.0 - smoothstep(-0.016, 0.0, film)) * pigment(0.37) * (0.35 + 0.88 * bell(13.0 * fibre)));
    vec2 v = rot(q - vec2(0.166, 0.407), -1.13 * beat);
    v += vec2(-0.096, 0.475);
    float shell = length(v * vec2(1.83, 0.814)) - 0.467 - 0.274 * breath;
    float a = angleOf(v);
    float r = length(v);
    float texturePhase = 4.0 * a - 6.0 * r + 0.9 * sin(6.0 * a + t);
    float lace = cell(4.0 * r + 0.36 * cos(texturePhase) + 0.21 * sin(t));
    float lit = pulse(9.0 * a + t + 3.0 * r);
    vec3 skin = pigment(0.09 * cos(texturePhase)) * (0.15 + 0.33 * lit);
    skin += neon(lace, 0.028 + treble * 0.041, 0.17 + 0.16 * lit) * (0.26 + 0.53 * lit);
    float chitin = relief(v * vec2(28.3, 12.7));
    float gleam = ridge(cos(13.0 * v.x + 7.8 * v.y + 2.3 * chitin - 2.0 * t));
    float sockets = bell(9.57 * cell(11.37 * v.y + 0.14 * sin(19.3 * v.x))) * bell(8.2 * cell(18.3 * v.x));
    skin *= 0.72 + 0.49 * chitin;
    skin += honey * (0.13 + 0.76 * gleam + 0.63 * sockets) * (chitin + 0.36);
    skin += forest * bell(21.62 * (shell + 0.153)) * (1.07 + 0.72 * sockets);
    col *= smoothstep(-0.011, 0.0, shell);
    col += skin * (1.0 - smoothstep(-0.043, 0.0, shell));
    col += enamel(shell, 0.014 + 0.013 * bass, 0.071, texturePhase);
    float inside = 1.0 - smoothstep(-0.033, 0.0, shell);
    float abdomen = length((q + vec2(0.0, 0.094)) * vec2(1.95, 0.72)) - 0.405;
    float bead = length(vec2(q.x, cell(q.y * 6.0) / 6.0));
    float scaleY = cell(q.y * 6.21 + q.x * q.x * 3.37);
    float groove = bell(13.1 * scaleY);
    float gloss = ridge(cos(17.8 * q.x + 1.23 * scaleY - 3.0 * t));
    vec3 thorax = forest * (0.087 + 0.51 * gloss) + honey * (0.43 * groove + 0.11 * sunSpot);
    col = mix(col, thorax, (1.0 - inside) * (1.0 - smoothstep(-0.017, 0.0, abdomen)));
    col += (enamel(abdomen, 0.024, 0.24, q.y + t) + enamel(bead - 0.052, 0.016, 0.29, t + q.y * 9.0) * (1.0 - smoothstep(0.47, 0.59, abs(q.y)))) * (1.0 - inside);
    for (int i = 0; i < 3; i++) {
        float k = float(i) - 1.0;
        vec2 knee = vec2(0.747 + 0.147 * cos(5.0 * t + k * 2.1), 0.433 * k + 0.088 * sin(5.0 * t + k * 2.1));
        float leg = min(segment(q, vec2(0.16, 0.12 * k), knee), segment(q, knee, vec2(0.927 - k * 0.25 + 0.123 * cos(5.0 * t + 2.1 * k), k * 0.673 - 0.084 + 0.13 * sin(5.0 * t + 2.1 * k))));
        col += (neon(leg, 0.012, 0.084) + neon(length(q - knee), 0.032, 0.23)) * (1.0 - inside);
    }
    col += enamel(length((q - vec2(0.0, 0.53)) * vec2(0.82, 1.27)) - 0.251, 0.04, 0.083, t);
    col += neon(cell(v.x * 11.0 + 0.14 * sin(v.y * 7.0)), 0.043, 0.18) * inside * 0.42;
    vec2 lens = q - vec2(0.146, 0.589);
    float iris = length(lens) * 1.37;
    float spoke = ridge(cos(19.0 * angleOf(lens) + 6.0 * iris + t));
    float pupil = 0.033 + 0.029 * bass;
    col *= smoothstep(0.095, 0.122, iris);
    col += neon(iris - 0.112, 0.007, 0.42) + neon(iris - pupil, 0.004 + 0.004 * treble, 0.21);
    col += pigment(0.37) * (0.21 + 1.1 * spoke) * smoothstep(pupil, pupil + 0.006, iris) * (1.0 - smoothstep(0.086, 0.1, iris));
    col += vec3(0.91, 0.93, 0.98) * bell(99.0 * length(lens - vec2(0.016, 0.033)));

    // Close leaves drift in front of the subject.
    for (int leafIndex = 3; leafIndex < 5; leafIndex++) {
        float rank = float(leafIndex);
        float bank = 0.071 + 0.058 * rank;
        float swivel = 0.538 + 0.169 * sin(rank * 4.29 + t) + 0.847 * sin(t + rank);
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
