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

vec2 wrap2(vec2 p) {
    return fract(p + vec2(0.5)) - vec2(0.5);
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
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

vec3 pattern(vec2 p, float t) {
    vec2 warpGrid = rot(p, 0.785398163) * 3.41;
    vec2 st = warpGrid + vec2(2.0, -2.0) * ((t + 0.35 * sin(2.0 * t)) / TAU);
    st += 0.49 * travelAmount() * vec2(sin(0.81 * warpGrid.y + 2.0 * t), cos(0.92 * warpGrid.x - t));
    vec2 q = wrap2(st);
    float width = 0.162 + 0.19 * shape;
    float w = 3.13 * px();
    float high = step(0.0, cos(PI * (floor(st.x + 0.5) + floor(st.y + 0.5))));
    float roll = 1.41 * travelAmount() * cos(2.0 * t - 1.26 * warpGrid.x + 0.76 * warpGrid.y);
    vec2 yarn = q + 0.031 * sin(TAU * st.yx + vec2(roll, -roll));
    vec2 d = abs(yarn) - vec2(width);
    vec2 h = sqrt(max(vec2(0.0), vec2(1.0) - yarn * yarn / (width * width)));
    vec2 thread = cos(31.0 * yarn / width + 3.0 * sin(TAU * st.yx) + vec2(4.0, -4.0) * t);
    vec2 lighting = vec2(0.156) + h * 0.78 + thread * (0.136 - 0.095 * smoothstep(0.005, 0.015, px()));
    vec3 warp = vec3(0.97, 0.39, 0.047) * lighting.x;
    vec3 weft = vec3(0.15, 0.89, 0.83) * lighting.y;
    warp += vec3(0.46, 0.42, 0.26) * bell(48.0 * (abs(yarn.x) - width * 0.71));
    weft += vec3(0.31, 0.39, 0.46) * bell(48.0 * (abs(yarn.y) - width * 0.71));
    float castX = 1.0 - relief * 0.89 * aa(abs(yarn.x + 0.064) - width - 0.032, 0.105);
    float castY = 1.0 - relief * 0.89 * aa(abs(yarn.y - 0.064) - width - 0.032, 0.105);
    vec3 dark = vec3(0.014, 0.018, 0.038);
    vec3 a = mix(mix(dark, warp * castY, aa(d.x, w)), weft, aa(d.y, w));
    vec3 b = mix(mix(dark, weft * castX, aa(d.y, w)), warp, aa(d.x, w));
    return mix(a, b, high);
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
