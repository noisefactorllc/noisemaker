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

vec3 inlayEye(vec3 base, vec2 pos, float size, vec3 shell, float w) {
    float r = length(pos);
    vec3 ink = vec3(0.042, 0.053, 0.071);
    vec3 iris = mix(base, ink, aa(r - size * 1.14, w));
    iris = mix(iris, shell, aa(r - size * 0.94, w));
    iris = mix(iris, ink, aa(r - size * 0.55, w));
    float shine = length(pos - size * vec2(-0.19, 0.31));
    return mix(iris, vec3(1.0), aa(shine - 0.187 * size, w));
}

vec3 pattern(vec2 p, float t) {
    // The conformal strip lifted to the hyperboloid, scaled by cos(latitude).
    // Fold by a full translation before reflecting. It spans two squares
    // and therefore preserves both the checker phase and the orientation.
    float course = p.y * 0.819;
    float latitude = PI * cell(course);
    float lane = floor(course + 0.5);
    float travel = travelAmount() * (0.573 * sin(t) + 0.224 * cos(2.0 * t + lane));
    float x = PI * p.x * 0.819 + travel;
    float period = 2.633915794;
    float scroll = floor(x / period + 0.5) * period;
    float e = exp(x - scroll);
    vec3 h = vec3(0.5 * (e - 1.0 / e), sin(latitude), 0.5 * (e + 1.0 / e));
    vec3 east = vec3(1.0, 0.0, 0.0);
    vec3 north = vec3(0.0, 1.0, 0.0);
    vec3 pole = vec3(0.0, 0.0, 1.0);
    float parity = 0.0;
    // Timelike coordinate last. Mirror normals have Lorentz norm squared two.
    for (int i = 0; i < 14; i++) {
        vec2 side = vec2(sign(h.x), 0.0);
        if (abs(h.x) < abs(h.y)) { side = vec2(0.0, sign(h.y)); }
        vec3 n = vec3(side * 1.73205081, 1.0);
        vec3 mirror = vec3(n.xy, -1.0);
        float d = dot(h, mirror);
        if (d <= 0.0) { break; }
        h -= n * d;
        east -= n * dot(east, mirror);
        north -= n * dot(north, mirror);
        pole -= n * dot(pole, mirror);
        parity = 1.0 - parity;
    }
    // Klein coordinates straighten the square for the inlay. The inverse
    // Lorentz frame gives the same growth stage throughout an entire tile.
    vec2 localUV = 0.8660254 * h.xy / max(h.z, 0.00001);
    float cx = scroll + 0.5 * log(max(0.0001, pole.z - east.z) / max(0.0001, pole.z + east.z));
    float cy = sign(north.z) * log(abs(north.z) + sqrt(1.0 + north.z * north.z));
    float crestX = 1.27 + travel + travelAmount() * (1.68 * cos(t + lane) + 0.79 * sin(2.0 * t));
    vec2 span = vec2((cx - crestX) * 0.338, 0.48 * (cy - 0.57 * sin(t - 0.78 * cx + lane)));
    float bloom = smoothstep(0.03, 0.83, exp(-dot(span, span)));
    float sweep = smoothstep(0.03, 0.96, bloom);
    float rhythm = 2.0 * t - 0.69 * cx + cy + parity * PI + 1.13 * sin(t - 1.59 * cy);
    float pitch = 2.22 * px() / max(0.0001, cos(latitude));
    float w = min(0.061, pitch);
    float r = length(localUV);
    float square = max(abs(localUV.x), abs(localUV.y));
    float margin = 0.5 - square;
    float flex = (0.48 + 1.24 * shape + 0.34 * travelAmount() * sin(rhythm - 5.1 * r)) * sweep;
    float turn = flex * (1.0 - smoothstep(0.0, 0.492, r));
    float a = angleOf(localUV) + turn;
    float blade = cell(a * 4.0 / TAU) * PI * 0.5;
    float axis = floor(a * 4.0 / TAU + 0.5);
    float huePair = 2.0 * fract(0.5 * (axis + parity));
    vec2 q = r * vec2(cos(blade), sin(blade));
    float reach = 0.894 * bloom;
    float slash = (q.x - abs(q.y)) * 0.7071;
    float tip = q.x + (0.77 + 0.051 * travelAmount() * sin(rhythm)) * abs(q.y);
    float wedge = max(-slash, tip - reach);
    vec3 ink = vec3(0.043, 0.098, 0.148);
    vec3 pearl = vec3(1.0, 0.915, 0.724);
    vec3 lake = vec3(0.036, 0.375, 0.409);
    vec3 coral = vec3(0.929, 0.276, 0.163);
    vec3 lacquer = mix(lake, coral, huePair);
    vec3 backing = mix(vec3(0.057, 0.234, 0.276), pearl, parity);
    float bevel = smoothstep(0.388, 0.451, square) - smoothstep(0.448, 0.488, square);
    backing *= 1.0 + relief * (0.21 * bevel * (localUV.y - localUV.x) + 0.117 * (localUV.y - localUV.x) + 0.167 * travelAmount() * sin(rhythm + 4.0 * localUV.x - 4.0 * localUV.y));
    float cove = abs(q.y) - 0.016 - 0.362 * q.x * q.x;
    float arch = q.x - 0.294 + q.y * q.y * 2.3;
    float rays = cell(9.32 * q.x - 5.72 * abs(q.y) + 0.56 * travelAmount() * sin(rhythm - 9.1 * q.y));
    float rib = bell(7.4 * rays) * smoothstep(0.001, 0.044, cove);
    float eyeY = abs(q.y) - 0.047;
    vec3 wing = lacquer * (0.871 + 0.153 * cos(6.1 * blade));
    wing += pearl * (0.319 * rib + 0.31 * relief * bell(48.0 * (q.y - 0.067 * q.x)));
    wing = mix(wing, pearl, aa(abs(cove) - 0.008, w));
    wing = mix(wing, pearl, aa(abs(arch) - 0.012, w));
    wing = inlayEye(wing, vec2(q.x - 0.393, eyeY), 0.032, pearl, w);
    vec3 col = mix(backing, wing, aa(wedge, w) * smoothstep(0.0, 0.021, reach));
    float rim = min(margin, mix(0.5, abs(wedge), smoothstep(0.0, 0.021, reach)));
    col += pearl * relief * 0.31 * bell(39.0 * (q.x - 0.244 - 0.094 * travelAmount() * sin(rhythm))) * aa(wedge, w);
    col = mix(col, mix(pearl, ink, 0.2 * parity), aa(abs(rim - 0.033) - 0.006, w));
    col *= 1.0 - 0.59 * relief * bell(42.1 * rim);
    col = mix(col, ink, aa(rim - 0.009, w));
    float hem = abs(cos(latitude));
    vec3 thread = mix(ink, pearl, 0.61 * bell((hem - 0.032) / (0.009 + 1.29 * px())));
    return mix(col, thread, smoothstep(0.084, 0.32, pitch));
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
