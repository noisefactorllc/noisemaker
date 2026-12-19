const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> relief: f32;
@group(0) @binding(7) var<uniform> motion: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var<uniform> tileOffset: vec2f;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn seg(p: vec2f, a: vec2f, b: vec2f) -> f32 {
    var d: vec2f = b - a;
    return length(p - a - d * clamp(dot(p - a, d) / max(0.0000001, dot(d, d)), 0.0, 1.0));
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

fn angleOf(p: vec2f) -> f32 {
    return atan2(p.y, p.x + 0.0000001);
}

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var g: vec2f = p * 1.218;
    var w: f32 = px() * 1.218;
    var beat: f32 = 2.0 * t - 2.4 * length(g) + 0.48 * sin(t + 2.18 * g.x);
    var shift: vec2f = vec2f(cos(beat), 0.58 * sin(beat * 2.0 - 1.6 * g.y)) * 0.217 * travelAmount();
    var q: vec2f = abs(wrap2(g));
    var f: vec2f = vec2f(max(q.x, q.y), min(q.x, q.y));
    var corner: vec2f = vec2f(0.5) - f.yx;
    var size: f32 = 0.063 + 0.047 * shape;
    var shunt: f32 = 0.039 * travelAmount() * sin(beat);
    var tooth: f32 = abs(f.x - 0.304 + shunt) + abs(f.y - 0.131) - size;
    var notch: f32 = abs(corner.x - 0.291 - shunt) + corner.y * 0.63 - size;
    var clover: f32 = length(f - vec2f(0.108, 0.0)) - size - shunt;
    var slit: f32 = seg(f, vec2f(0.141 + shunt * 0.33), vec2f(0.337 - shunt * 0.511)) - 0.424 * size;
    var petal: f32 = min(min(tooth, notch), min(clover, slit));
    var star: f32 = length(corner) - size - 0.023 - 0.034 * cos(8.0 * angleOf(corner));
    var cut: f32 = min(petal, star);
    var crease: f32 = min(f.y, 0.7071 * (f.x - f.y));
    var lower: vec2f = abs(wrap2(g + shift - vec2f(0.25)));
    var trace: f32 = cell(3.0 * (lower.x + lower.y));
    var blue: vec3f = vec3f(0.093, 0.104, 0.341);
    var mint: vec3f = vec3f(0.179, 0.91, 0.831);
    var yellow: vec3f = vec3f(1.0, 0.828, 0.406);
    var lowerGrid: vec3f = mix(blue, mint, aa(abs(trace) - 0.247, w * 5.3));
    lowerGrid *= 1.0 - relief * 0.81 * bell(31.7 * cut);
    var upper: vec3f = mix(vec3f(0.976, 0.217, 0.346), vec3f(0.657, 0.036, 0.258), aa(f.x + f.y - 0.5, w));
    upper = mix(upper, yellow, aa(abs(cut - 0.029) - 0.009, w));
    upper *= 1.0 - relief * 0.32 * bell(49.3 * crease);
    upper += yellow * relief * (0.47 * bell(191.3 * cut) + 0.143 * pulse(11.71 * f.y + beat + f.x));
    return mix(upper, lowerGrid, aa(cut, w * 1.37));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * (position.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    var color: vec3f = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted), 1.0); }
    return vec4f(clamp(shifted, vec3f(0.0), vec3f(1.0)), 1.0);
}
