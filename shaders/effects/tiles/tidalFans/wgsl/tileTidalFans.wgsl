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
    var g: vec2f = p * 1.021;
    var w: f32 = px() * 1.021;
    var pitch: f32 = 0.303 + shape * 0.147;
    var y: f32 = g.y + 0.092 * travelAmount() * sin(TAU * g.x + 2.0 * t);
    var row: f32 = floor((y - 0.588) / pitch) + 1.0;
    var ink: vec3f = vec3f(0.024, 0.099, 0.197);
    var cream: vec3f = vec3f(0.968, 0.882, 0.68);
    var col: vec3f = ink;
    for (var i: i32 = 0; i < 3; i++) {
        var j: f32 = row + 2.0 - f32(i);
        var k: f32 = floor(g.x - 0.5 * j + 0.5);
        var rhythm: f32 = 2.0 * t + j * PI * 0.5 + k * PI + 0.96 * sin(t - 2.12 * j + 1.67 * k);
        var q: vec2f = vec2f(cell(g.x - 0.5 * j), y - j * pitch);
        var r: f32 = length(q * vec2f(1.0, 0.857));
        var d: f32 = r - 0.497;
        var ripple: f32 = cell(r * 11.0 - 0.394 * travelAmount() * sin(rhythm - r * 12.0)) / 11.0;
        var wave: vec3f = mix(ink, vec3f(0.089, 0.486, 0.532), pulse(j * PI + 7.6 * r));
        wave = mix(wave, cream, aa(abs(ripple) - 0.012, w));
        wave = mix(wave, vec3f(0.991, 0.497, 0.137), aa(abs(d + 0.068) - 0.014, w));
        var fluting: f32 = abs(r * sin(8.0 * angleOf(q) + 1.41 * travelAmount() * sin(rhythm)));
        wave += cream * 0.441 * aa(fluting - 0.039, w * 6.31) * aa(r - 0.387, w);
        wave = mix(wave, ink, aa(d + 0.409, w));
        wave = mix(wave, cream, aa(r - 0.037 - 0.012 * travelAmount() * sin(rhythm), w));
        wave = mix(wave, cream, aa(abs(d) - 0.022, w));
        wave *= 1.0 - relief * 0.47 * bell(65.0 * (ripple + 0.021));
        wave += relief * cream * 0.48 * bell(56.0 * (d + 0.014)) * pulse(9.0 * q.x + rhythm);
        col *= 1.0 - relief * 0.77 * bell(29.0 * d);
        col = mix(col, wave, aa(d, w));
    }
    return col;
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
