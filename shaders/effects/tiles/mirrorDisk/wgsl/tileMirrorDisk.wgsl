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

fn pattern(p: vec2f, t: f32) -> vec3f {
    var v: vec2f = p * 0.706;
    var uv: vec2f = wrap2(v) * 2.0;
    var r: f32 = length(uv);
    // A disk automorphism moves the focal point while keeping the rim fixed.
    var focus: vec2f = travelAmount() * vec2f(0.576 * cos(t - 1.47 * floor(v.x + 0.5)), 0.249 * sin(2.0 * t + 1.77 * floor(v.y + 0.5)));
    var num: vec2f = uv - focus;
    var den: vec2f = vec2f(1.0 - dot(focus, uv), focus.y * uv.x - focus.x * uv.y);
    var scale: f32 = 1.0 / dot(den, den);
    var shifted: vec2f = scale * vec2f(dot(num, den), num.y * den.x - num.x * den.y);
    var q: vec2f = rot(shifted, 0.42 * travelAmount() * sin(t - 0.69 * sin(2.0 * t)));
    var stretch: f32 = (1.0 - dot(focus, focus)) * scale;
    var radius: f32 = min(0.999, length(shifted));
    var distanceToFocus: f32 = log((1.0 + radius) / (1.0 - radius));
    var growth: f32 = exp(-0.42 * distanceToFocus * distanceToFocus);
    // A geodesic orthogonal to the disk cuts a triangle with angles pi/4, pi/5 and pi/2.
    var k: f32 = cos(PI / 5.0);
    var offset: f32 = k / sqrt(k * k - 0.5);
    var r2: f32 = offset * offset - 1.0;
    for (var i: i32 = 0; i < 14; i++) {
        q = abs(q);
        q = vec2f(max(q.x, q.y), min(q.x, q.y));
        var delta: vec2f = q - vec2f(offset, 0.0);
        var fold: f32 = r2 / max(0.00001, dot(delta, delta));
        if (fold <= 1.0 || r >= 1.0) { break; }
        q = vec2f(offset, 0.0) + delta * fold;
        stretch *= fold;
    }
    var edge: f32 = min(q.y, min(0.70710678 * (q.x - q.y), length(q - vec2f(offset, 0.0)) - sqrt(r2)));
    var petals: f32 = (0.039 + 0.021 * shape) * growth * cos(8.0 * angleOf(q));
    var d: f32 = abs(length(q) - 0.14 - 0.14 * shape - petals) - 0.023;
    var band: f32 = min(edge, abs(d));
    var w: f32 = min(0.051, px() * 1.43 * stretch);
    var f: f32 = pulse(log(stretch) * 1.42 + t * 2.0);
    var ink: vec3f = mix(vec3f(0.017, 0.082, 0.119), vec3f(0.19, 0.63, 0.47), f);
    ink = mix(ink, vec3f(0.94, 0.22, 0.049) * (0.46 + 0.53 * f), growth * aa(d + 0.014, w));
    ink += vec3f(1.0, 0.69, 0.23) * aa(band - 0.009, w) * (0.74 + 0.21 * f);
    ink *= 1.0 - relief * 0.73 * bell(57.0 * (edge - 0.031));
    ink = mix(ink, vec3f(0.41, 0.36, 0.19), smoothstep(0.009, 0.078, px() * stretch));
    var background: vec3f = vec3f(0.091, 0.021, 0.103) + vec3f(0.27, 0.12, 0.11) * bell(91.0 * (r - 1.08));
    var sub: vec2f = wrap2(v - vec2f(0.5)) * 2.0;
    var cut: f32 = 0.224 + 0.046 * cos(8.0 * angleOf(sub) + t);
    background += vec3f(0.81, 0.49, 0.12) * bell(81.0 * (length(sub) - cut));
    return mix(background, ink, aa(r - 0.983, px() * 2.1)) + vec3f(0.96, 0.78, 0.34) * bell(154.0 * (r - 0.98));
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
