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

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.53);
    var grit: f32 = fbm(q * 9.0);
    var shiftY: f32 = floor(5.1 * q.x) / 5.1;
    var bank: f32 = 0.28 * sin(shiftY * 3.48) + 0.069 * drive * sin(t + 2.41 * shiftY);
    var fault: f32 = 0.086 * drive * cos(t - 1.92 * shiftY);
    q.y -= bank + 0.037 * grit;
    var d: f32 = abs(q.y) - 0.112 - 0.183 * shape - fault;
    var h: f32 = 0.072 + 0.152 * grit;
    var a: f32 = 0.18 + 0.13 * grit;
    var dye: f32 = 0.08;
    for (var i: i32 = 0; i < 5; i++) {
        var j: f32 = f32(i);
        var scaleJ: f32 = 1.65 + j * 1.24;
        var x: f32 = (q.x + 0.41 * fault * sign(q.y)) * scaleJ + 3.1 * j;
        var r: f32 = hash21(latticeCell(vec2f(floor(x), 2.0 * j + sign(q.y))));
        var sway: f32 = drive * sin(t + 2.12 * j + r);
        var y: f32 = d - 0.166 * j + 0.187 * r + 0.068 * sway;
        var breakY: f32 = fract((4.1 + 1.24 * r) * y + 0.063 * grit);
        breakY -= smoothstep(1.0 - clamp(px() * 6.9, 0.043, 0.231), 1.0, breakY);
        var bevel: f32 = min(y, (0.5 - abs(cell(x - 0.5))) / scaleJ);
        var lip: f32 = smoothstep(0.0, 0.017 + 0.033 * r, bevel);
        var z: f32 = 0.264 + j * 0.111 + 0.109 * r + 0.059 * lip + 0.049 * sway + 0.027 * breakY;
        var k: f32 = smoothstep(-0.009, 0.009, y) * smoothstep(-0.016, 0.016, z - h);
        h = mix(h, z + 0.033 * grit, k);
        a = mix(a, 0.229 + 0.286 * r + 0.19 * lip + 0.12 * grit + 0.117 * breakY, k);
        dye = mix(dye, 0.29 + 0.22 * sign(q.y) + 0.29 * r, k);
    }
    return vec4f(h, a, dye, 0.64);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 2.064;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 4.104) * drive;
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
