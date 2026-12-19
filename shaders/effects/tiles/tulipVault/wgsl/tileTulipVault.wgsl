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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn wrap2(p: vec2f) -> vec2f {
    return fract(p + vec2f(0.5)) - vec2f(0.5);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

fn hexCell(point: vec2f) -> vec2f {
    var period: vec2f = vec2f(1.0, 1.73205081);
    var a: vec2f = wrap2(point / period) * period;
    var b: vec2f = wrap2(point / period - vec2f(0.5)) * period;
    return mix(a, b, step(dot(b, b), dot(a, a)));
}

fn hexRadius(point: vec2f) -> f32 {
    var v: vec2f = abs(point);
    return max(v.x, dot(v, vec2f(0.5, 0.8660254)));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var w: f32 = px() * 1.137;
    var plane: vec2f = p * 1.137;
    var q: vec2f = hexCell(plane);
    var r: f32 = length(q);
    var a: f32 = angleOf(q);
    var id: vec2f = plane - q;
    var timeV: f32 = 2.0 * t + TAU * (id.x + id.y / 1.73205081) / 3.0;
    var lift: f32 = travelAmount() * sin(timeV - 8.14 * r + 0.87 * sin(t + 1.83 * id.y + 5.61 * r));
    var spin: f32 = 0.159 * lift + PI / 6.0;
    var s: f32 = cell((a + spin) * 6.0 / TAU) * PI / 3.0;
    var v: vec2f = r * vec2f(cos(s), sin(s));
    var ink: vec3f = vec3f(0.03, 0.13, 0.319);
    var green: vec3f = vec3f(0.036, 0.551, 0.497);
    var white: vec3f = vec3f(1.0, 0.943, 0.827);
    var red: vec3f = vec3f(0.831, 0.171, 0.153);
    var edge: f32 = 0.5 - hexRadius(q);
    var wedge: vec2f = rot(q, -floor(6.0 * a / TAU + 0.5) * PI / 3.0);
    var spandrel: f32 = abs(wedge.y) + 0.487 - wedge.x - 0.134;
    var diamond: f32 = max(abs(spandrel + 0.047) - 0.011, edge - 0.11);
    var petal: f32 = r - 0.183 - 0.047 * cos(6.0 * a + 2.37 * lift);
    var col: vec3f = mix(ink, green, aa(petal, w));
    col = mix(col, white, aa(abs(petal) - 0.011, w));
    col = mix(col, green, aa(spandrel, w));
    col = mix(col, white, aa(diamond, w));
    var back: f32 = v.y - 0.046 * sin(17.21 * v.x + lift);
    var stalk: f32 = max(abs(back) - 0.011, v.x - 0.31);
    col = mix(col, white, aa(stalk, w));
    var leaf: f32 = (v.x - 0.263) * (v.x - 0.263) * 5.93 + abs(abs(v.y) - 0.099 + 0.037 * lift) - 0.033;
    col = mix(col, white, aa(leaf, w));
    col = mix(col, ink, aa(leaf + 0.023, w));
    var bud: vec2f = v - vec2f(0.347 + 0.041 * shape, 0.0);
    var open: f32 = 0.066 + 0.023 * lift;
    var petals: f32 = max(length(bud * vec2f(0.77, 1.0)) - open, bud.x - 0.068 - 0.039 * cos(97.0 * bud.y));
    col = mix(col, white, aa(petals - 0.008, w));
    col = mix(col, red, aa(petals, w));
    col += white * 0.63 * aa(petals, w) * bell(191.3 * bud.y);
    col = mix(col, white, aa(r - 0.087 - 0.021 * cos(6.0 * a + lift), w));
    col = mix(col, red, aa(r - 0.049, w));
    col += white * relief * (0.24 * bell(13.7 * (q.x + 0.183 * sin(timeV))) + 0.61 * bell(193.4 * (edge - 0.034)));
    col *= 1.0 - 0.63 * relief * bell(41.7 * edge);
    return mix(col, white * 0.81, aa(edge - 0.006, w));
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
