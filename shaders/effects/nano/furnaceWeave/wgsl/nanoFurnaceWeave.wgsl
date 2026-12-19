@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> motion: f32;

const TAU: f32 = 6.28318530718;
const PI: f32 = 3.14159265359;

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

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.71) * vec2f(1.94, 2.36);
    q += 0.229 * vec2f(cos(1.69 * q.y + drive * cos(t)), sin(1.14 * q.x + drive * sin(t)));
    var ash: f32 = fbm(q * 3.1);
    q += vec2f(0.087 * (ash - 0.5));
    var sheet: vec4f = vec4f(0.16 + 0.12 * ash, 0.4, 0.52, 0.68);
    for (var i: i32 = 0; i < 2; i++) {
        var j: f32 = f32(i);
        var v: vec2f = mix(q, q.yx, j);
        var id: f32 = floor(v.y + 0.5);
        var x: f32 = v.x + 0.09 * drive * cos(t + id * 0.51);
        var roll: f32 = cos(PI * (x + id + j));
        var y: f32 = cell(v.y);
        var u: f32 = y + 0.017 * sin(6.1 * x + id * 1.43);
        var tape: f32 = 0.313 + 0.061 * shape + 0.058 * cos(id * 2.43);
        var frequency: f32 = 6.22 + 0.92 * sin(2.22 * id + j);
        var filament: f32 = cell(u * frequency + 0.08 * sin(6.42 * v.x + 0.8 * id));
        var crest: f32 = sqrt(max(0.0, 1.0 - 4.0 * filament * filament));
        var h: f32 = 0.374 + (0.136 + 0.119 * shape) * roll + 0.064 * crest + 0.051 * ash;
        h += 0.098 * bell(u / 0.315) + 0.008 * sin(85.0 * u + 2.12 * sin(v.x * 5.41));
        var m: f32 = (1.0 - smoothstep(tape, tape + 0.037, abs(u))) * smoothstep(0.0, 0.049, h - sheet.x);
        sheet = mix(sheet, vec4f(h, 0.384 + 0.13 * crest + 0.146 * bell(u / 0.319), 0.23 + 0.47 * j + 0.19 * ash, 0.62), m);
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
    var track: f32 = t + 5.3535;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 6.048) * drive;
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
