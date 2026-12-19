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

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float pulse(float a) {
    return 0.5 + 0.5 * cos(a);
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

float catBand(float center, float front) {
    float ramp = 5.0 - 20.0 * abs(cell((center - 5.0) / 20.0));
    return clamp(0.543 + 0.179 * (ramp - front), 0.0, 1.0);
}

float cheekCut(float edgeID, float y, float front, float t) {
    float stage = catBand(edgeID, front);
    float parity = 1.0 - 4.0 * fract(0.5 * floor(edgeID));
    float v = cell(y);
    float stairs = smoothstep(0.0, 0.279, stage) * (1.0 - smoothstep(0.31, 0.633, stage));
    float cheeks = smoothstep(0.296, 0.907, stage);
    float shoulder = 0.131 * clamp((0.227 - abs(v)) * 13.1, -1.0, 1.0);
    float bend = -0.104 * sin(TAU * v) + 0.024 * travelAmount() * cos(2.0 * t + PI * edgeID) * sin(2.0 * TAU * v);
    return parity * (stairs * shoulder + cheeks * bend);
}

vec3 pattern(vec2 p, float t) {
    vec2 uv = p * 2.529;
    float w = 2.529 * px();
    float front = travelAmount() * (1.32 * sin(t + 0.19 * sin(2.0 * t - 0.76 * uv.y)) + 0.217 * sin(3.0 * t + 1.221));

    // One vertical boundary owns the cut on both sides of each column.
    float boundary = floor(uv.x) + 0.5;
    float bend = cheekCut(boundary, uv.y, front, t);
    float side = uv.x - boundary - bend;
    float colID = floor(uv.x) + step(0.0, side);
    float odd = 2.0 * fract(0.5 * colID);
    float dir = 1.0 - 2.0 * odd;
    float stage = catBand(colID, front);
    float x = uv.x - colID;
    float dx = abs(x);
    float roof = smoothstep(0.0, 0.269, stage) * (1.0 - smoothstep(0.281, 0.618, stage));
    float teeth = smoothstep(0.193, 0.728, stage);
    float eyes = smoothstep(0.377, 0.817, stage);
    float mask = smoothstep(0.539, 0.939, stage);
    float beat = 2.0 * t + PI * colID;
    float height = 0.151 + 0.173 * shape + 0.063 * travelAmount() * sin(beat);
    float point = max(0.0, 1.0 - 5.69 * abs(dx - 0.318));
    float crown = roof * max(0.0, 1.0 - 2.0 * dx) * 0.263;
    float cut = crown + teeth * (height * point + 0.081 * max(0.0, 1.0 - 3.27 * dx));
    float y = cell(dir * uv.y - cut) + cut;
    float row = floor(dir * uv.y - cut + 0.5);
    float seam = min(abs(side), (0.5 - abs(y - cut)) / (1.0 + 0.51 * teeth));
    vec2 q = vec2(dx, y);

    vec3 ink = vec3(0.047, 0.041, 0.092);
    vec3 ochre = vec3(0.941, 0.518, 0.149);
    vec3 indigo = vec3(0.224, 0.174, 0.353);
    vec3 blush = vec3(0.981, 0.537, 0.479);
    vec3 pearl = vec3(1.0, 0.884, 0.677);
    float shade = 2.0 * fract(row * 0.5);
    vec3 fur = mix(ochre, indigo, odd);
    vec3 back = mix(indigo, ochre, odd);
    float outcrop = 0.661 * dx + abs(y - cut) - 0.969 * teeth;
    vec3 col = mix(fur, back, shade * aa(-outcrop - w, w));
    float insert = dx + abs(y - crown);
    float split = smoothstep(0.261, 0.491, stage) * (1.0 - smoothstep(0.469, 0.679, stage));
    float diamond = insert - (0.31 + 0.051 * travelAmount() * sin(beat)) * roof;
    col = mix(col, pearl, aa(diamond, w) * smoothstep(0.0, 0.031, roof));
    col = mix(col, ink, aa(diamond + 0.091, w));
    float angular = abs(dx + 0.73 * abs(y - 0.041) - 0.294) - 0.011;
    col = mix(col, pearl, aa(angular + 0.079 * (1.0 - split), w));

    // The corners of the lozenge separate and grow into the two eyes.
    vec2 lid = q - vec2(0.203 * eyes, 0.052);
    float blink = travelAmount() * pow(pulse(3.0 * t + odd * 2.47 + row * PI + 1.38 * colID), 15.0);
    float almond = mix(0.733 * abs(lid.x), 4.172 * lid.x * lid.x, mask);
    float iris = abs(lid.y) + almond - 0.098 * eyes * (1.0 - 0.891 * blink);
    float pupil = abs(lid.x - 0.03 * sign(x) * dir * travelAmount() * sin(beat)) + 1.17 * lid.y * lid.y;
    col = mix(col, ink, aa(iris + 0.024 - 0.039 * eyes, w));
    col = mix(col, vec3(0.376, 0.921, 0.699), aa(iris + 0.008, w) * smoothstep(0.011, 0.029, pupil + 0.051 * (1.0 - mask)));
    float inner = abs(q.x - 0.318) * 1.43 + abs(q.y - 0.492 - 0.239 * height) - 0.16 * teeth;
    col = mix(col, blush, aa(inner + 0.012, w) * smoothstep(0.011, 0.054, seam));
    float jaw = length((q - vec2(0.089, -0.234)) * vec2(0.813, 1.0)) + 0.021 - 0.244 * mask;
    col = mix(col, pearl, aa(jaw + 0.007, w));
    float nose = max(dx - y - 0.131, y + 0.061);
    float muzzle = abs(length(q - vec2(0.061, -0.139)) - 0.061);
    col = mix(col, ink, aa(nose + 0.061 * (1.0 - mask), w));
    col = mix(col, ink, aa(muzzle + 0.014 - 0.028 * mask, w) * aa(y + 0.139, w));
    float whisker = abs(cell(14.0 * (y + 0.207 - (0.117 + 0.059 * travelAmount() * sin(3.0 * t)) * dx))) / 14.0;
    float reach = max(dx - 0.431 * mask, max(0.151 - dx, abs(y + 0.181) - 0.09));
    col = mix(col, ink, aa(max(reach, whisker - 0.009), w));
    float marking = abs(cell(q.x * 6.83 + 0.51 * q.y * q.y + 0.081 * travelAmount() * cos(beat + 4.31 * y)));
    col = mix(col, ink, 0.51 * aa(marking - mask * 0.243, 6.83 * w) * smoothstep(0.471 - 0.29 * mask, 0.47 + 0.021, y));
    col += pearl * relief * (0.34 * bell(71.0 * (seam - 0.038)) + 0.153 * bell(7.0 * (x - 0.211 * travelAmount() * cos(beat))));
    return mix(col, ink, aa(seam - 0.013, w));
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
