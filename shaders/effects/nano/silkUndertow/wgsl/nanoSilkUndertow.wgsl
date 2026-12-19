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

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, -0.59);
    var fly: f32 = noise2(q * 7.13);
    var sheet: vec4f = vec4f(0.082 + 0.065 * fly, 0.32, 0.23, 0.59);
    for (var i: i32 = 0; i < 16; i++) {
        var j: f32 = f32(i);
        var a: f32 = TAU * hash21(latticeCell(vec2f(j, 4.0)));
        var thick: f32 = 0.014 + 0.0032 * j;
        var pivotF: vec2f = vec2f(1.59 * sin(4.8 * j), 0.81 * cos(2.76 * j));
        var v: vec2f = rot(q - pivotF, a * 0.38 + 0.25 * drive * sin(t + a));
        v.y += 0.224 * sin(3.17 * v.x + j + 0.24 * sin(a) + 0.64 * drive * cos(t + j));
        var w: f32 = 0.93 + 0.21 * cos(j + a);
        var b: f32 = 0.245 + 0.61 * shape + 0.16 * sin(a);
        var r: f32 = length(vec2f(v.x, v.y / b));
        var d: f32 = abs(r - w) / thick;
        var ridge: f32 = sqrt(max(0.0, 1.0 - d * d));
        var spiral: f32 = pulse(2.8 * d + 14.2 * v.x - 8.5 * v.y + j + drive * sin(t));
        var h: f32 = 0.153 + 0.029 * j + 0.082 * ridge + 0.014 * spiral + 0.099 * v.x + 0.069 * sin(j + v.y * 6.4);
        var separate: f32 = 0.456 * bell((r - w - thick * (1.54 + 0.37 * spiral)) * 63.0) * smoothstep(-0.32, 0.46, v.x);
        var alpha: f32 = max(separate, 1.0 - smoothstep(0.679, 1.288, d)) * smoothstep(0.0, 0.024, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.408 + 0.213 * pulse(j) + 0.151 * ridge, 0.34 + 0.27 * cos(a), 0.164), alpha);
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
    var track: f32 = t + 0.387;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 0.432) * drive;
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
