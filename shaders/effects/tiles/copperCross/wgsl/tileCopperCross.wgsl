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
    var grid: vec2f = p * 1.119;
    var q: vec2f = wrap2(grid);
    var crossUV: vec2f = wrap2(grid - vec2f(0.5));
    var w: f32 = px() * 1.119;
    var id: vec2f = floor(grid + vec2f(0.5));
    var turn: f32 = 2.0 * t + PI * (id.x + id.y) + 0.97 * sin(t - 1.88 * length(id));
    var swell: f32 = 0.031 * travelAmount() * sin(turn);
    var size: f32 = 0.278 + 0.041 * shape + swell;
    var a: f32 = angleOf(q);
    var r: f32 = length(q);
    var d: f32 = min(max(abs(q.x), abs(q.y)), 0.70710678 * (abs(q.x) + abs(q.y))) - size;
    var vine: f32 = 8.0 * a + 4.61 * travelAmount() * cos(turn - 8.07 * r);
    var lobe: f32 = length(vec2f((r - 0.171) * 0.294, r * sin(vine * 0.5))) - 0.059;
    var seed: f32 = r - 0.073 - 0.021 * cos(vine);
    var cobalt: vec3f = vec3f(0.063, 0.138, 0.281);
    var teal: vec3f = vec3f(0.137, 0.637, 0.631);
    var white: vec3f = vec3f(0.918, 0.835, 0.693);
    var copper: vec3f = vec3f(0.859, 0.434, 0.161);
    var ra: f32 = length(crossUV);
    var scroll: f32 = ra - 0.181 - 0.067 * cos(4.0 * angleOf(crossUV) + 2.93 * travelAmount() * sin(2.0 * t + 1.53 * length(grid - crossUV) - 5.2 * ra));
    var glaze: vec3f = mix(teal, cobalt, 0.42 * pulse(31.7 * ra));
    glaze = mix(glaze, white, aa(abs(scroll) - 0.014, w));
    glaze = mix(glaze, cobalt, aa(abs(scroll + 0.046) - 0.016, w));
    glaze = mix(glaze, copper, aa(ra - 0.081, w));
    glaze = mix(glaze, white, aa(ra - 0.037, w));
    var star: vec3f = mix(white, cobalt, aa(lobe - 0.011, w));
    star = mix(star, teal, aa(lobe + 0.011, w));
    star = mix(star, copper, aa(seed, w));
    star = mix(star, cobalt, aa(r - 0.047, w));
    star = mix(star, cobalt, aa(abs(d + 0.061) - 0.011, w));
    var col: vec3f = mix(glaze, star, aa(d, w));
    var filigree: f32 = bell(14.1 * cell(a * 32.0 / TAU + 0.291 * sin(r * 37.1)));
    col = mix(col, copper, aa(abs(d + 0.033) - 0.017, w) * (0.61 + 0.39 * filigree));
    var glint: f32 = pulse(4.31 * grid.x + 3.27 * sin(2.0 * t) + 2.37 * r);
    var craquelure: f32 = noise2(grid * 39.0);
    col *= 0.922 + 0.112 * craquelure;
    col *= 1.0 - 0.19 * relief * bell(41.0 * (d - 0.053));
    col *= 1.0 - 0.49 * relief * bell(53.3 * d);
    col += white * relief * (0.069 * glint + 0.36 * bell(137.31 * (d + 0.021)));
    return mix(col, cobalt * 0.39, aa(abs(d) - 0.009, w));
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
