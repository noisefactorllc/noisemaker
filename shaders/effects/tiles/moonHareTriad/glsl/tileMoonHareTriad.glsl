#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Linear Display P3 to linear sRGB (D65).
vec3 nmP3Linear(vec3 c) {
    return vec3(dot(c.rg, vec2(1.22493995, -0.224940095)),
                dot(c.rg, vec2(-0.042056822, 1.04205693)),
                dot(c, vec3(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
vec3 nmP3ToWorking(vec3 c) {
    vec3 m = abs(c);
    vec3 decoded = sign(c) * mix(pow((m + vec3(0.055)) / 1.055, vec3(2.4)), m / 12.92, lessThanEqual(m, vec3(0.04045)));
    vec3 rgb = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * mix(1.055 * pow(m, vec3(1.0 / 2.4)) - vec3(0.055), m * 12.92, lessThanEqual(m, vec3(0.0031308)));
}


uniform vec2 fullResolution;
uniform vec2 tileOffset;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float shape;
uniform float relief;
uniform float motion;
uniform float hueRotation;
out vec4 fragColor;

const float TAU = 6.28318530718;

const float PI = 3.14159265359;
float px() {
    return 2.0 / (fullResolution.y * zoom);
}

vec2 rot(vec2 p, float a) {
    return cos(a) * p + sin(a) * vec2(-p.y, p.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
}

float angleOf(vec2 p) {
    return atan(p.y, p.x + 0.0000001);
}

float aa(float dist, float width) {
    float w = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
float travelAmount() {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

vec2 hexCell(vec2 point) {
    vec2 period = vec2(1.0, 1.73205081);
    vec2 a = wrap2(point / period) * period;
    vec2 b = wrap2(point / period - vec2(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

float hexRadius(vec2 point) {
    vec2 v = abs(point);
    return max(v.x, dot(v, vec2(0.5, 0.8660254)));
}

vec3 inlayEye(vec3 base, vec2 pos, float size, vec3 shell, float w) {
    float r = length(pos);
    vec3 ink = vec3(0.042, 0.053, 0.071);
    vec3 iris = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    float shine = length(pos - size * vec2(-0.19, 0.31));
    vec3 detail = mix(iris, vec3(1.0), aa(shine - 0.187 * size, w));
    return mix(base, detail, smoothstep(0.0, w, size));
}

float hareIsland(vec2 anchor, vec2 focus, vec2 spread, float lean) {
    // The Gaussian falls below the crystal threshold before the lattice repeats.
    vec2 period = vec2(12.0, 10.39230485);
    vec2 offset = wrap2((anchor - focus) / period) * period;
    vec2 axis = rot(offset, -lean) / spread;
    float level = exp(-0.5 * dot(axis, axis));
    return smoothstep(0.213, 0.631, level);
}

vec3 pattern(vec2 p, float t) {
    vec2 plane = 2.463 * p;
    float w = 2.463 * px();
    vec2 focus = travelAmount() * vec2(0.78 * sin(t + 0.37 * sin(2.0 * t)), 0.18 + 0.256 * cos(2.0 * t));
    float breath = travelAmount() * cos(2.0 * t - 0.271);
    vec2 spread = vec2(2.387 + 0.516 * breath, 1.389 - 0.311 * breath);
    float lean = 0.254 * travelAmount() * sin(2.0 * t + 0.213);
    vec2 base = hexCell(plane);
    vec2 origin = plane - base;

    // Sampling the midpoint gives both neighbours the same edge state.
    // Reversing its normal reverses the offset and preserves the shared cut.
    float axisID = floor(6.0 * angleOf(base) / TAU + 0.5);
    vec2 n = rot(vec2(1.0, 0.0), axisID * PI / 3.0);
    vec2 mid = origin + 0.5 * n;
    float edgeStage = hareIsland(mid, focus, spread, lean);
    float along = dot(base, vec2(-n.y, n.x));
    float shoulder = abs(along);
    float cusp = max(0.0, 1.0 - shoulder * 14.1);
    float cheekCut = max(0.0, 1.0 - abs(shoulder - 0.131) * 14.71);
    float tooth = 0.071 * cusp - 0.043 * cheekCut;
    float flex = 0.051 * sin(along * 17.6) * (1.0 - smoothstep(0.131, 0.236, shoulder));
    float hinge = smoothstep(0.043, 0.391, edgeStage) * (1.0 - smoothstep(0.493, 0.857, edgeStage));
    float tiltEdge = smoothstep(0.306, 0.873, edgeStage) * (1.0 + 0.196 * travelAmount() * sin(2.0 * t + mid.x * PI));
    float offset = cos(PI * axisID) * tiltEdge * tooth + hinge * flex;
    float bound = 0.5 - hexRadius(base) + offset;
    vec2 q = base - n * step(bound, 0.0);
    vec2 id = plane - q;
    float stage = hareIsland(id, focus, spread, lean);
    float rim = abs(bound);
    float knot = smoothstep(0.011, 0.419, stage);
    float blossom = smoothstep(0.181, 0.633, stage);
    float wreath = blossom * (1.0 - smoothstep(0.563, 0.765, stage));
    float tips = smoothstep(0.423, 0.907, stage);
    float mask = smoothstep(0.66, 0.931, stage);
    float cycle = 2.0 * t + TAU * (id.x + id.y / 1.73205081) / 3.0 - 1.13 * length(id - focus);
    float radius = length(q);
    float twist = knot * (1.0 - 0.86 * mask);
    float spin = (PI / 6.0) * (1.0 - knot) + (0.894 + 0.753 * travelAmount() * sin(cycle)) * twist * (1.0 - smoothstep(0.136, 0.507, radius));
    float a = angleOf(q) + spin;
    float sector = floor(3.0 * a / TAU + 0.5);
    float tilt = cell(3.0 * a / TAU) * TAU / 3.0;
    vec2 u = radius * vec2(cos(tilt), sin(tilt));
    vec2 f = vec2(u.x, abs(u.y));
    vec2 link = rot(f, -PI / 3.0);
    float cleft = abs(link.y);
    float slide = 0.033 * travelAmount() * sin(cycle + 1.48);
    float width = 0.026 + 0.051 * shape;
    float span = 0.251 * tips;
    float pinna = abs(link.x - 0.144 + slide) + 0.613 * link.y * link.y - width * tips;
    float ear = max(pinna, abs(link.y) - span) + 0.011 * (1.0 - tips);
    vec2 cheek = f - vec2(0.332, 0.0);
    float petals = 0.057 * wreath * sin(6.0 * tilt + 2.0 * t);
    float head = (0.207 + 0.056 * cos(3.0 * tilt)) * blossom + petals - radius;
    vec3 ink = vec3(0.061, 0.119, 0.146);
    vec3 leaf = vec3(0.099, 0.373, 0.329);
    vec3 honey = vec3(0.977, 0.613, 0.187);
    vec3 ivory = vec3(1.0, 0.906, 0.699);
    float tone = pulse(TAU * sector / 3.0 + 0.527);
    vec3 coat = mix(vec3(0.811, 0.286, 0.147), ivory, tone);
    float radial = cell(radius * 9.1 + 0.196 * cos(6.0 * a));
    vec3 col = mix(leaf, ink, 0.409 + 0.449 * bell(11.0 * radial));
    float fold = abs(cheek.y - 0.221 + 0.363 * cheek.x);
    vec3 face = mix(coat, ink, aa(fold + 0.011 - 0.029 * tips, w));
    face = mix(face, leaf, aa(cleft + 0.013 - 0.071 * knot + 0.033 * mask, w));
    face *= 1.0 - 0.53 * relief * bell(23.1 * cleft);
    col = mix(col, face, aa(head, w));
    col = mix(col, ink, aa(cleft - 0.009, w));
    col = mix(col, ivory, aa(ear, w));
    col = mix(col, vec3(0.849, 0.343, 0.251), aa(ear + 0.021, w));
    float trim = min(ear, head);
    col = mix(col, ink, aa(abs(trim) - 0.008, w));
    float rosette = knot * (1.0 - tips);
    float diamond = abs(cheek.x - 0.031) + abs(cheek.y - 0.101) - 0.089 * rosette;
    col = mix(col, ink, aa(diamond + 0.019, w));
    col = mix(col, honey, aa(diamond + 0.036, w));
    col = inlayEye(col, cheek - vec2(0.031, 0.109), 0.061 * mask, honey, w);
    float nose = abs(cheek.x - 0.167) + cheek.y * 0.763 - 0.039 * tips;
    col = mix(col, ink, aa(nose + 0.011 * (1.0 - tips), w));
    float muzzle = length(cheek - vec2(0.113, 0.039)) - 0.039;
    col = mix(col, ink, aa(abs(muzzle) + 0.012 - 0.021 * mask, w) * aa(cheek.y - 0.04, w));
    float corolla = radius - 0.141 * wreath - 0.027 * wreath * cos(6.0 * a - 3.0 * t);
    col = mix(col, ivory, aa(abs(corolla) + 0.023 - 0.043 * wreath, w));
    float seed = radius - blossom * (0.049 + 0.014 * cos(6.0 * a - 3.0 * t));
    col = mix(col, honey, aa(seed + 0.016 * (1.0 - blossom), w));
    col += relief * honey * (0.421 * bell(91.3 * (rim - 0.031)) + 0.373 * blossom * bell(127.0 * seed));
    return mix(col, ink, aa(rim - 0.012, w));
}

void main() {
    vec2 p = (2.0 * (gl_FragCoord.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    float t = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    vec3 color = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    vec3 axis = vec3(0.57735026919);
    float a = TAU * (hueRotation / 360.0);
    vec3 shifted = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { fragColor = vec4(nmP3ToWorking(shifted), 1.0); return; }
    fragColor = vec4(clamp(shifted, vec3(0.0), vec3(1.0)), 1.0);
}
