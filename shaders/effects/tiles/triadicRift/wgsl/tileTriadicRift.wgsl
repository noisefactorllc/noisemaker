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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var v: vec2f = p * 0.88 + vec2f(0.0, 0.49) * travelAmount();
    var skew: vec2f = vec2f(v.x - 0.577350269 * v.y, v.y * 1.15470054);
    var q: vec2f = fract(skew);
    var side: f32 = step(1.0, q.x + q.y);
    q = abs(q - vec2f(side));
    var bary: vec3f = vec3f(q.x, q.y, 1.0 - q.x - q.y);
    var a: f32 = 0.0;
    var w: f32 = px() * 1.04;
    var border: f32 = 10.0;
    var rank: f32 = 0.0;
    for (var i: i32 = 0; i < 5; i++) {
        var edge: f32 = min(min(bary.x, bary.y), bary.z);
        border = min(border, edge / w);
        var largest: f32 = max(max(bary.x, bary.y), bary.z);
        if (largest < 0.5) { break; }
        a = a * 0.44 + dot(step(vec3f(0.5), bary), vec3f(1.3, 3.9, 6.2));
        bary = 2.0 * bary - step(vec3f(0.5), bary);
        w *= 2.0;
        rank += 1.0;
    }
    if (rank < 5.0) { bary = vec3f(1.0) - 2.0 * bary; }
    var plate: f32 = min(min(bary.x, bary.y), bary.z);
    var pulseHeight: f32 = pulse(2.0 * t + a + rank + side + 1.49 * sin(t - 3.43 * skew.y + 1.31 * skew.x));
    var vCut: f32 = 0.061 + 0.113 * shape + 0.046 * travelAmount() * (2.0 * pulseHeight - 1.0);
    var base: vec3f = mix(vec3f(0.19, 0.029, 0.36), vec3f(0.089, 0.61, 0.97), pulseHeight);
    var face: vec3f = 1.0 - smoothstep(vec3f(plate), vec3f(plate + 0.018), bary);
    var light: f32 = dot(face, cos(vec3f(0.0, 2.094395, -2.094395) + vec3f(t + a)));
    base *= 0.77 + relief * (0.54 * light + 0.74 * plate);
    base += vec3f(0.94, 0.41, 0.14) * bell(38.0 * (plate - vCut)) * relief / (1.0 + 0.36 * rank);
    base *= 0.27 + 0.73 * smoothstep(0.0, 1.6, border);
    return base;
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
