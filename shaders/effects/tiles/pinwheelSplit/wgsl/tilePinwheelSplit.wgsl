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

fn pinDist(q: vec2f) -> f32 {
    return min(min(q.x, q.y), 0.447213595 * (2.0 - q.x - 2.0 * q.y));
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    // Precompute the fixed grid rotation so subdivision starts in the same basis on both backends.
    let basis: vec2f = 0.993622291 * p + 0.112759671 * vec2f(-p.y, p.x);
    var x: vec2f = basis * 0.524 + travelAmount() * vec2f(0.38, 0.0);
    var q: vec2f = fract(x / vec2f(2.0, 1.0)) * vec2f(2.0, 1.0);
    var orient: f32 = 0.0;
    var handedness: f32 = 1.0;
    if (q.x + q.y * 2.0 > 2.0) { q = vec2f(2.0, 1.0) - q; orient = PI; }
    var rim: f32 = 6.0;
    var detail: f32 = 1.0;
    var tag: f32 = 0.0;
    // Split along the altitude and the midpoints of the larger child.
    for (var i: i32 = 0; i < 3; i++) {
        rim = min(rim, pinDist(q) * detail);
        var foot: vec2f = vec2f(0.4, 0.8);
        var lng: vec2f = vec2f(-0.4, -0.8);
        var sht: vec2f = vec2f(-0.4, 0.2);
        if (q.x * 2.0 > q.y) {
            lng = vec2f(0.8, -0.4);
            sht = vec2f(-0.2, -0.4);
            if (q.x + 2.0 * q.y < 1.0) {
                foot = vec2f(0.2, 0.4);
            } else if (q.x > q.y * 0.5 + 1.0) {
                foot = vec2f(1.2, 0.4);
            } else if (4.0 * q.x + 3.0 * q.y < 4.0) {
                // Divide the inner rectangle on the opposite diagonal. Its
                // children must have the other handedness for new directions.
                foot = vec2f(0.2, 0.4);
                sht = -sht;
            } else {
                foot = vec2f(1.2, 0.4);
                lng = -lng;
            }
        }
        tag = tag * 0.39 + foot.x + foot.y;
        orient += handedness * angleOf(lng);
        handedness *= sign(lng.x * sht.y - lng.y * sht.x);
        q = vec2f(dot(q - foot, lng) * 2.5, dot(q - foot, sht) * 5.0);
        detail *= 0.447213595;
    }
    var fine: f32 = pinDist(q) * detail;
    var r: f32 = pulse(orient + 1.7 * tag + t + 1.48 * sin(2.0 * t + 1.9 * basis.x - basis.y));
    var ink: vec3f = mix(vec3f(0.05, 0.17, 0.23), vec3f(0.12, 0.73, 0.74), r);
    if (tag > 1.71) { ink = mix(vec3f(0.57, 0.092, 0.15), vec3f(1.0, 0.68, 0.36), r); }
    ink *= 0.67 + 0.26 * q.y + relief * (0.48 * pulse(6.0 * q.x - 2.0 * t + orient + tag - 1.87 * basis.y));
    ink += vec3f(1.0, 0.82, 0.59) * relief * bell((fine - (0.003 + 0.014 * shape)) * 280.0);
    return mix(vec3f(0.034, 0.028, 0.094), ink, aa(0.0017 + 0.003 * shape - min(fine, rim - 0.0046), px() * 0.43));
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
