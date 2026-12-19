@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn rot(p: vec2f, angleRad: f32) -> vec2f {
    return cos(angleRad) * p + sin(angleRad) * vec2f(-p.y, p.x);
}

fn hash21(id: vec2i) -> f32 {
    var x: u32 = u32(id.x) * 1597334677u + u32(id.y) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn latticeCell(p: vec2f) -> vec2i {
    return vec2i(floor(p));
}

fn noise2(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var b: f32 = mix(hash21(latticeCell(a)), hash21(latticeCell(a + vec2f(1.0, 0.0))), u.x);
    var c: f32 = mix(hash21(latticeCell(a + vec2f(0.0, 1.0))), hash21(latticeCell(a + vec2f(1.0))), u.x);
    return mix(b, c, u.y);
}

fn fbm(p: vec2f) -> f32 {
    var q: vec2f = p;
    var value: f32 = 0.0;
    var weight: f32 = 0.53333333;
    for (var i: i32 = 0; i < 4; i++) {
        value += weight * noise2(q);
        q = vec2f(q.x * 1.79 - q.y * 1.13, q.x * 1.13 + q.y * 1.79) + vec2f(8.4, 4.6);
        weight *= 0.5;
    }
    return value;
}

fn smin(a: f32, b: f32, k: f32) -> f32 {
    var h: f32 = clamp(0.5 + 0.5 * (b - a) / max(k, 0.00001), 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.32) * vec2f(1.451, 1.923);
    var bed: f32 = fbm(q * 4.8);
    var substrate: f32 = 0.21 + 0.117 * cos(2.91 * q.y - 1.37 * q.x + drive * sin(t)) + 0.178 * bed;
    q += 0.449 * vec2f(sin(0.87 * q.y), cos(0.77 * q.x + 0.57 * drive * cos(t)));
    var sheet: vec4f = vec4f(substrate, 0.34 + bed * 0.22, 0.13, 0.81);
    for (var j: i32 = 1; j >= -1; j--) {
        for (var i: i32 = -1; i < 2; i++) {
            var id: vec2f = floor(q) + vec2f(f32(i), f32(j));
            var r: f32 = hash21(latticeCell(id));
            var z: f32 = hash21(latticeCell(id + vec2f(11.0)));
            var ext: f32 = (0.33 + shape * 0.63) * z + 0.062 * z * drive * sin(t + TAU * r);
            var x: vec2f = q - id - vec2f(0.242 + 0.417 * r, 0.241 + 0.313 * z);
            x = rot(x, 0.428 * (z - 0.5));
            x.y -= ext * 0.48;
            var w: f32 = 0.323 + 0.181 * r;
            var side: f32 = length(vec2f(x.x, x.y + clamp(-x.y, 0.0, ext))) - w;
            var rupture: f32 = 0.167 * (bed - 0.53) + 0.033 * sin(18.1 * x.x + r * 7.33);
            var tip: f32 = length(x * vec2f(0.991, 1.0 + 0.244 * r)) - w + rupture;
            side = smin(side + max(0.0, rupture), tip, 0.031);
            var mask: f32 = 1.0 - smoothstep(-0.028, 0.014, side);
            var cap: f32 = 1.0 - smoothstep(-0.035, 0.015, tip);
            var bevel: f32 = 0.05 * bell(tip * 16.0);
            var ridges: f32 = 0.014 * sin(x.x * 49.0 + 3.11 * bed + z);
            var h: f32 = 0.284 + 0.366 * ext + 0.135 * z + bevel + cap * 0.077;
            h += (1.0 - cap) * (ridges - 0.234 * tip) + 0.103 * bed;
            mask *= smoothstep(-0.031, 0.084, h - substrate);
            sheet = mix(sheet, vec4f(h, 0.48 + 0.23 * cap + 0.117 * bed, 0.21 + r * 0.42 + cap * 0.18, 0.73), mask);
        }
    }
    return sheet;
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.0955;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 5.832) * drive;
    var surface: vec4f = specimen(p, t, drive);
    var grain: f32 = noise2(p * 87.0) - 0.5;
    var grain2: f32 = noise2(p * 187.0) - 0.5;
    var rough: f32 = surface.w * (grain + 0.52 * grain2);
    surface.x += 0.007 * rough;
    surface.y *= 1.0 + 0.27 * rough;
    return clamp(surface, vec4f(0.0), vec4f(1.0));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
