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

    // Hot gilded smoke inside a field of broken, counterturning temple rings.
    float sun = length(p);
    float theta = angleOf(p);
    float sigil = cell(sun * 4.2 - 2.0 * t / TAU + 0.14 * sin(9.0 * theta + t));
    float occult = ridge(sin(12.0 * theta + 5.0 * t + 3.0 * sin(3.0 * theta - t)));
    col = (pigment(0.54) * (0.3 + 0.61 * occult) * bell(3.0 * (sun - 0.81)) + pigment(0.68) * (0.08 + 0.88 * occult) * bell(25.0 * sigil));
    // The far vault refracts the central light through successive layers of vapour.
    float radial = length(p);
    float bearing = angleOf(p);
    float spiralFlow = 0.43 * radial + t + 0.238 * sin(3.0 * bearing - 2.0 * t);
    vec2 sootUV = 3.7 * (cos(spiralFlow) * p + sin(spiralFlow) * vec2(-p.y, p.x));
    float soot = relief(sootUV);
    float patina = relief(4.86 * sootUV + vec2(1.29 * soot));
    float fume = bell(13.5 * (soot + 0.26 * patina - 0.71));
    float beam = ridge(cos(7.0 * bearing - 3.0 * t + 2.3 * soot + 0.71 * patina));
    vec3 bronze = mix(pigment(0.583), vec3(1.0, 0.95, 0.66), 0.18);
    vec3 indigo = mix(pigment(0.129), vec3(0.86, 0.91, 1.0), 0.083);
    float descent = bell(1.79 * (radial - 1.123));
    vec3 vault = indigo * (0.073 + 0.312 * soot + 0.293 * fume * patina);
    vault += bronze * (0.17 * fume + 0.21 * beam) * (soot + patina * 0.39);
    col = (0.74 + 0.61 * patina) * col + vault * descent;
    // Fluted basalt pillars and hammered gold across the receding halls.
    for (int wall = 0; wall < 3; wall++) {
        float plane = float(wall);
        float run = 0.91 + plane * 0.33 + 0.089 * sin(t + plane);
        float faceX = abs(p.x + 0.127 * cos(t + plane)) - run;
        float slopeX = faceX - (0.09) * p.y * p.y;
        float halfWidth = 0.083 + 0.036 * plane;
        float surface = slopeX / halfWidth;
        float level = p.y * (1.91 - plane * 0.239) + 0.622 * plane + 0.037 * cos(2.0 * t + plane);
        float carving = relief(vec2(surface * 2.47, 16.09 * level));
        float cut = abs(cell(level)) + 0.066 * abs(surface);
        float escarpment = abs(surface) - 0.81 - 0.271 * bell(6.9 * cut) + 0.089 * carving;
        float flute = ridge(cos(13.04 * surface + 0.547 * carving));
        float low = 1.0 / (1.0 + 2.6 * plane);
        vec3 stone = indigo * (0.053 + low * 0.13 + flute * 0.15) * (0.38 + carving);
        stone += bronze * (0.26 + beam + 0.51 * low) * (0.35 * bell(13.7 * (surface + 0.77)) + 0.81 * bell(57.0 * (cut - 0.161))) * carving;
        float crack = bell(26.1 * (carving - 0.69)) * (0.34 + 0.61 * flute);
        stone += bronze * crack * (0.271 + 1.16 * beam) * bell(3.21 * surface);
        col = mix(col, stone, (1.0 - smoothstep(-0.031, 0.047, escarpment)));
    }
    vec2 face = rot(p - vec2(0.103 * sin(2.0 * t), 0.062 * sin(3.0 * t)), 0.09 * sin(2.0 * t + 2.0));
    face += vec2(0.137 * sin(2.0 * t) * face.y, 0.0);
    vec2 q = vec2(abs(face.x), face.y);
    // Articulated shoulder scales slide over the lower colonnade.
    vec2 mantle = q - vec2(0.19, -0.119 + 0.044 * sin(3.0 * t));
    float armour = length(mantle * vec2(0.72, 1.0));
    float sweep = angleOf(vec2(-mantle.y, mantle.x));
    float lamella = cell(4.21 * sweep + 0.61 * armour);
    float tier = 4.81 * armour + 0.17 * sin(2.0 * t + sweep) + 0.29 * abs(lamella);
    float lamina = cell(tier);
    float guard = max(max(mantle.y + 0.116 + 0.22 * mantle.x, armour - 1.29), abs(sweep) - 1.03);
    float lip = min(0.5 - abs(lamella), 0.5 - abs(lamina));
    float polish = ridge(cos(6.43 * sweep + 1.27 * lamina - t));
    vec3 armourColor = indigo * (0.054 + 0.53 * polish) * (0.261 + patina);
    armourColor += bronze * (0.19 + 0.86 * polish) * (bell(18.1 * lip) + 1.23 * bell(13.07 * length(vec2(lamella, lamina + 0.29))));
    col = mix(col, armourColor, 1.0 - smoothstep(-0.02, 0.013, guard));
    col += bronze * bell(116.0 * guard) * (0.213 + 0.89 * polish);
    float beat = 0.19 * cos(4.0 * t) + 0.29 * bass;
    float hinge = 0.123 * sin(4.0 * t) + 0.103 * bass;
    vec2 horn = rot(q - vec2(0.49, 0.35), -hinge) - vec2(0.38, 0.534);
    float hook = length(horn * vec2(1.07, 1.0)) - 0.59;
    float reach = smoothstep(-0.41, 0.55, horn.x);
    float spread = 0.021 + 0.121 * (1.0 - reach);
    float hornEdge = max(abs(hook) - spread, max(-0.409 - horn.x, horn.y + 0.113 + 0.44 * abs(hook)));
    float rings = 39.0 * angleOf(horn) - 5.0 * t;
    col *= smoothstep(-0.023, 0.0, hornEdge);
    col += enamel(hornEdge, 0.009, 0.55, 11.0 * q.x - 4.0 * t);
    col += pigment(0.56 + 0.043 * cos(rings)) * (0.18 + 0.97 * pulse(rings)) * (1.0 - smoothstep(-0.016, 0.0, hornEdge));
    vec2 v = vec2(q.x - 0.37 - q.y * 0.25 - 0.32 * q.y * q.y, q.y + 0.09);
    float shell = max(abs(v.x) + 0.39 * abs(v.y) - 0.444 - 0.09 * beat, abs(v.y) - 0.574 - beat * 0.14);
    float inside = 1.0 - smoothstep(-0.021, 0.0, shell);
    float cut = abs(v.x + 0.21 * sin(3.0 * v.y)) - 0.65 * abs(v.y);
    float spec = ridge(cos(7.0 * cut + 4.0 * v.y - 3.0 * t));
    vec3 lacquer = pigment(0.154 + 0.1 * sin(10.0 * cut + 2.0 * t)) * (0.12 + 0.75 * spec);
    lacquer += pigment(0.59) * bell(18.0 * cell(cut * 4.6 + 0.18 * sin(7.0 * q.y - t))) * (0.12 + 0.62 * treble);
    vec2 maskUV = v * vec2(0.76, 1.21);
    float hammered = relief(maskUV * 26.73);
    float cheek = q.x - 0.361 - 0.46 * v.y - 0.19 * sin(5.1 * v.y);
    float inset = length(vec2(cheek, 0.75 * (v.y + 0.163))) + 0.06 * hammered;
    float wire = cell(7.81 * inset + 0.215 * cos(16.0 * v.y - 2.0 * t));
    lacquer *= 0.53 + hammered;
    lacquer += bronze * (0.174 + 0.64 * spec) * bell(12.0 * wire);
    lacquer += pigment(0.486) * (0.17 + 0.78 * hammered * hammered) * bell(23.0 * (inset - 0.211));
    lacquer += bronze * smoothstep(0.53, 0.89, hammered) * bell(18.3 * (shell + 0.11));
    float brow = abs(v.y - 0.231 - 0.39 * v.x) - 0.073 + 0.57 * v.x * v.x;
    float cheekPlate = abs(v.y + 0.23 - 0.211 * v.x) - 0.057 + v.x * v.x * 0.31;
    float reliefEdge = min(cheekPlate, brow);
    lacquer *= 0.69 + 0.37 * smoothstep(-0.031, 0.092, reliefEdge);
    lacquer += bronze * (bell(74.0 * reliefEdge) + 0.31 * bell(39.3 * (reliefEdge + 0.041))) * (0.29 + 1.19 * hammered);
    lacquer += pigment(0.422) * bell(21.0 * (v.y + 0.131 - 0.45 * v.x)) * (0.36 + 0.39 * hammered);
    col = mix(col, lacquer, inside);
    col += enamel(shell, 0.021, 0.58, t + 9.0 * v.x);
    col += enamel(segment(q, vec2(0.0, 0.185), vec2(0.0, -0.48)) - 0.052, 0.029, 0.59, 4.0 * t + 6.0 * q.y);
    float featherY = -q.y - 0.393 - 0.036 * sin(4.0 * t + q.x * 8.3);
    float featherX = q.x + 0.093 * featherY * sin(3.0 * t);
    float tusk = max(abs(cell(featherX * 11.0)) - 0.398 + 1.06 * featherY, max(-featherY, featherY - 0.36 + 0.31 * featherX));
    float frill = smoothstep(0.056, 0.129, featherX) * (1.0 - smoothstep(0.351, 0.47, featherX));
    col += bronze * frill * (0.27 + ridge(cos(37.0 * featherY - 4.0 * t))) * (1.0 - smoothstep(0.0, 0.05, tusk));
    float gem = length(vec2(q.x * 1.27, q.y - 0.347));
    col *= smoothstep(0.052, 0.098, gem);
    col += enamel(gem - 0.087, 0.016, 0.587, t + q.y * 12.0) + pigment(0.482) * 1.44 * bell(26.1 * gem);
    float blink = 1.0 - 0.963 * ridge(ridge(cos(3.0 * t - 2.13)));
    vec2 lens = rot(v, -0.41) - vec2(0.0, 0.112);
    float opening = abs(lens.y) + 2.85 * lens.x * lens.x - 0.116 * blink;
    lens -= vec2(sign(face.x) * (0.057 + 0.056 * mid) * sin(2.0 * t + 0.67 * sin(5.0 * t) + mid), 0.0);
    float iris = length(lens);
    float spokes = ridge(cos(32.0 * angleOf(lens) + 17.0 * iris - 3.0 * t));
    float pupil = length(lens * vec2(1.66, 0.74)) - 0.049 - 0.022 * bass;
    vec3 gaze = pigment(0.49) * (0.34 + 2.1 * spokes) * bell(13.0 * iris) * smoothstep(-0.003, 0.003, pupil);
    gaze += neon(iris - 0.106, 0.008, 0.09) + vec3(4.0 * bell(84.0 * length(lens - vec2(0.026, 0.047))));
    col = mix(col, gaze, 1.0 - smoothstep(-0.011, 0.002, opening));
    col += neon(opening, 0.009, 0.42);

    // Temple incense curls around two wavering braziers.
    vec2 coal = vec2(abs(p.x + 0.07 * sin(t)) - 1.36, p.y + 0.61);
    float flame = relief(vec2(4.8 * coal.x + 0.7 * cos(2.0 * t), 4.3 * coal.y + 0.81 * sin(5.0 * t)));
    float smoke = coal.x + 0.22 * coal.y * sin(4.0 * t - 9.1 * coal.y) + 0.18 * (flame - 0.57);
    float torch = bell((10.71 + 10.32 * flame) * smoke) * smoothstep(-0.039, 0.034, coal.y);
    col += bronze * torch * (4.31 * flame * bell(5.43 * coal.y) + 0.59 * fume);
    float bowl = max(length(coal * vec2(0.79, 1.21)) - 0.12, coal.y);
    float stand = min(bowl, max(abs(coal.x) - 0.033, coal.y + 0.041));
    col = mix(col, indigo * 0.081 + bronze * 0.76 * bell(113.1 * stand), 1.0 - smoothstep(-0.007, 0.006, stand));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
