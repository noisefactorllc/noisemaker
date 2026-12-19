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

const TAU: f32 = 6.28318530718;

const PI: f32 = 3.14159265359;
fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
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

fn lattice6(p: vec2f) -> vec2f {
    var step6: vec2f = vec2f(1.0, 1.732050808);
    var a: vec2f = wrap2(p / step6) * step6;
    var b: vec2f = wrap2(p / step6 - vec2f(0.5)) * step6;
    if (dot(a, a) < dot(b, b)) { return a; }
    return b;
}

fn plane6(p: vec2f) -> f32 {
    var v: vec2f = abs(p);
    return max(v.x, dot(v, vec2f(0.5, 0.866025404)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var x: vec2f = rot(p, PI * 0.5) * 1.61 + travelAmount() * vec2f(0.31, 0.0);
    var q: vec2f = lattice6(x);
    var ctr: vec2f = x - q;
    q = rot(q, -PI / 6.0);
    var turn: f32 = floor(3.0 * angleOf(q) / TAU + 0.5);
    var local: vec2f = rot(q, -turn * TAU / 3.0);
    var st: vec2f = vec2f(0.866025404 * local.x + 0.5 * local.y, 0.866025404 * local.x - 0.5 * local.y) * 2.0 - vec2f(0.5);
    var key: f32 = pulse(1.84 * ctr.y + 3.1 * ctr.x - t);
    var flip: f32 = 0.25 * (1.0 + cos(2.0 * t - 1.86 * ctr.y + 1.21 * sin(t - 2.17 * ctr.x)));
    var halfSide: f32 = 0.211 + 0.117 * shape + 0.139 * travelAmount() * (0.61 - 2.0 * flip);
    var d: f32 = box2(st, vec2f(halfSide));
    var edge: f32 = box2(st, vec2f(0.494));
    var wall: vec3f = mix(vec3f(0.14, 0.18, 0.39), vec3f(0.37, 0.21, 0.63), step(0.1, turn));
    if (abs(turn) < 0.1) { wall = vec3f(0.88, 0.67, 0.96); }
    var height: f32 = 0.29 * travelAmount() * (key - 0.5);
    var roof: f32 = box2(st - vec2f(height), vec2f(halfSide * (0.86 - travelAmount() * flip)));
    var panel: vec3f = mix(vec3f(0.03, 0.57, 0.76), vec3f(1.0, 0.39, 0.35), key);
    panel *= 0.37 + 0.47 * step(0.0, st.x - st.y + height) + 0.15 * turn;
    var w: f32 = px() * 3.7;
    var col: vec3f = mix(wall, vec3f(0.051, 0.029, 0.14), aa(d, w));
    var shade: f32 = box2(st - vec2f(height * 0.37, height * 0.56), vec2f(halfSide * (0.86 - travelAmount() * flip)));
    col *= 1.0 - 0.7 * relief * aa(shade - 0.03, w * 1.4);
    col = mix(col, panel, aa(roof, w));
    col += relief * vec3f(0.52, 0.78, 1.0) * (bell(67.0 * (d - 0.021)) + 0.61 * bell(58.0 * (roof + 0.036)));
    return col * (1.0 - 0.82 * bell(77.0 * edge));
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
