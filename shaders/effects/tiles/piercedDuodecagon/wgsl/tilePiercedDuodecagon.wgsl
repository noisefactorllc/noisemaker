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
    var g: vec2f = p * 1.277;
    var q: vec2f = hexCell(g);
    var id: vec2f = g - q;
    var w: f32 = px() * 1.277;
    var phi: f32 = 2.0 * t - 2.0943951 * (id.x + id.y / 1.7320508) + 1.38 * sin(t - length(id) * 1.35);
    var r: f32 = length(q);
    var a: f32 = angleOf(q);
    var gate: f32 = hexRadius(q);
    var pitch: f32 = 0.137 * travelAmount() * sin(phi + 9.4 * r);
    var edge: f32 = 0.5 - gate;
    var breath: f32 = travelAmount() * cos(t - dot(id, vec2f(1.71, 1.37)));
    var opening: f32 = (0.021 + 0.056 * shape) * (1.0 + 0.43 * breath);
    var leafA: f32 = abs(r * sin(6.0 * (a + pitch))) * 0.77;
    var leafB: f32 = abs(r * sin(6.0 * (a - pitch)));
    var slit: f32 = min(max(leafA - opening, r - 0.44), max(leafB - 0.031, 0.237 - r));
    var star: f32 = r - 0.161 - 0.035 * breath - 0.057 * cos(12.0 * a + pitch * 14.0);
    var rail: f32 = min(abs(gate - 0.458), abs(r - 0.264));
    var d: f32 = max(max(min(star, slit), 0.018 - rail), 0.009 - edge);
    var spoke: vec2f = rot(q, -floor(a * 6.0 / TAU + 0.5) * PI / 3.0);
    var bead: f32 = abs(edge - 0.031) + 0.481 * abs(abs(spoke.y) - 0.136) - 0.027;
    d = min(d, bead);
    var brass: vec3f = vec3f(0.541, 0.302, 0.123);
    var glow: vec3f = vec3f(1.0, 0.692, 0.259);
    var halo: f32 = bell(r * 3.65) * (0.86 + 0.37 * travelAmount() * sin(phi + r * 31.0));
    var amber: vec3f = vec3f(0.86, 0.191, 0.038) + glow * halo * (1.27 + 1.19 * breath);
    var metal: vec3f = brass * (0.31 + 0.37 * pulse(12.0 * a)) + vec3f(0.061, 0.013, 0.029);
    metal += relief * glow * (0.68 * bell((d - 0.007) * 143.0) + 0.39 * bell((rail - 0.007) * 111.0));
    metal *= 1.0 - relief * 0.69 * bell(95.0 * edge);
    var col: vec3f = mix(metal, amber, aa(d, w * 2.37));
    var cap: f32 = r - 0.111 + 0.027 * breath + 0.014 * cos(12.0 * a + 2.67 * travelAmount() * sin(phi));
    col = mix(col, vec3f(0.079, 0.34, 0.361) * (0.57 + relief * 0.92 * pulse(39.0 * q.x + 27.0 * q.y + sin(phi))), aa(cap, w));
    col = mix(col, glow, aa(abs(r - 0.061 - 0.014 * travelAmount() * sin(6.0 * a + phi)) - 0.011, w));
    return col + glow * relief * (0.209 * halo + 0.41 * bell(171.0 * cap));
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
