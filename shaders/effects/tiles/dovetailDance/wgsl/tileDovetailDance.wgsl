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

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn noise2(p: vec2f) -> f32 {
    let a = vec2i(floor(p));
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(a), hash21(a + vec2i(1, 0)), u.x);
    var c: f32 = mix(hash21(a + vec2i(0, 1)), hash21(a + vec2i(1)), u.x);
    return mix(b, c, u.y);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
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
    var g: vec2f = 1.666 * rot(p, -0.46364761);
    var w: f32 = px() * 1.67;
    // The two halves of each joint must agree on its phase.
    var q: vec2f = wrap2(g);
    var board: vec2f = floor(g + vec2f(0.5));
    var joint: vec2f = board + 0.5 * sign(q);
    var wave: vec2f = vec2f(1.31 * joint.x + 0.79 * board.y, 0.92 * board.x - 1.37 * joint.y);
    var beat: vec2f = vec2f(t, -2.0 * t) + wave + 0.77 * sin(2.0 * wave - vec2f(2.0 * t, t));
    var depth: vec2f = vec2f(0.152 + 0.083 * shape) + 0.123 * travelAmount() * sin(beat);
    var seat: vec2f = 0.15 * travelAmount() * cos(beat + 0.38 * sin(beat * 2.0));
    var side: vec2f = 0.5 * vec2f(1.0) - abs(q);
    var offset: vec2f = abs(q.yx - seat);
    var bevel: vec2f = offset - vec2f(0.071) - 0.47 * side;
    var tip: vec2f = max(bevel, side - depth);
    var advance: vec2f = step(tip, vec2f(0.0)) * step(q, vec2f(0.0));
    var id: vec2f = g - q - advance;
    var under: vec2f = max(tip, q);
    var rim: vec2f = max(side, vec2f(0.071) - offset);
    var lip: vec2f = max(offset - vec2f(0.071), -q);
    var cuts: vec2f = min(abs(under), max(rim, -lip));
    var edge: f32 = min(cuts.x, cuts.y);
    var phaseV: f32 = PI * (id.x + id.y);
    var alt: f32 = pulse(phaseV);
    var uv: vec2f = g - id;
    var local: vec2f = mix(uv, uv.yx, alt);
    var boardTone: f32 = noise2(id * 1.61);
    var burl: f32 = noise2(local * vec2f(1.71, 6.73) + id * 5.11);
    var sheen: f32 = bell(6.1 * (local.x - 0.39 * local.y - 0.74 * sin(t + dot(id, vec2f(1.3, 0.6)))));
    var grain: f32 = pulse(178.0 * local.y + 23.0 * burl) * (1.0 - smoothstep(0.005, 0.021, w));
    var walnut: vec3f = vec3f(0.349, 0.143, 0.073);
    var maple: vec3f = vec3f(0.917, 0.651, 0.369);
    var col: vec3f = mix(walnut, maple, alt) * (0.649 + 0.136 * grain + 0.29 * burl + 0.177 * boardTone);
    col += vec3f(0.23, 0.144, 0.073) * relief * sheen * (0.62 + grain);
    col *= 1.0 - relief * 0.71 * bell(37.1 * edge);
    col += relief * vec3f(0.584, 0.477, 0.239) * bell(129.4 * (edge - 0.031));
    col = mix(col, mix(maple, walnut, alt), aa(abs(edge - 0.059) - 0.011, w));
    return mix(col, vec3f(0.117, 0.067, 0.034), aa(edge - 0.012, w));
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
