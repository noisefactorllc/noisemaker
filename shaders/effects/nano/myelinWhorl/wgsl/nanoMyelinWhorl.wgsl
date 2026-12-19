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

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
}

fn cycle() -> f32 {
    if (motion == 0.0) { return TAU * fract(phase); }
    return TAU * fract(time + phase);
}

// Height toward the detector, reflectance, material mix and grain.
fn specimen(p: vec2f, t: f32, drive: f32) -> vec4f {
    var q: vec2f = rot(p, 0.38);
    q += 0.113 * vec2f(sin(3.31 * q.y + 0.6 * drive * sin(t)), sin(3.17 * q.x + 0.52 * drive * cos(t)));
    var closest: f32 = 6.0;
    var adjacent: f32 = 9.0;
    var ringId: f32 = 0.0;
    var localTilt: f32 = 0.0;
    for (var i: i32 = 0; i < 13; i++) {
        var j: f32 = f32(i);
        var a: f32 = j * 2.4;
        var spread: f32 = sqrt(0.58 * j);
        var c: vec2f = spread * vec2f(cos(a), sin(a));
        var v: vec2f = q - c;
        var r: f32 = length(v * vec2f(0.861, 1.13)) + 0.071 * sin(a);
        adjacent = min(adjacent, max(r, closest));
        if (r < closest) {
            closest = r;
            ringId = j;
            localTilt = atan2(v.y, v.x + 0.00001);
        }
    }
    var f: f32 = noise2(9.12 * q);
    var tube: f32 = 0.112 + 0.067 * sin(ringId * 2.42);
    var a: f32 = closest * (6.47 + 8.74 * shape + 1.17 * cos(4.33 * ringId)) + 0.223 * sin(3.0 * localTilt) + 0.31 * f;
    a += 0.551 * drive * cos(t + 2.83 * closest + ringId);
    var shell: f32 = pulse(a * TAU);
    var organic: f32 = fbm(11.7 * q);
    var mortar: f32 = smoothstep(0.001, 0.127, adjacent - closest);
    var rim: f32 = smoothstep(tube * 0.63, tube + 0.08, closest);
    var reliefH: f32 = 0.397 + 0.146 * sin(ringId * 3.17 + 1.26) + 0.079 * shell - 0.077 * closest + 0.092 * organic;
    reliefH += 0.094 * cos(closest * 13.0 + 0.57 * sin(localTilt * 5.0)) + 0.082 * f;
    var raised: f32 = mix(0.143 + organic * 0.079, reliefH, rim);
    return vec4f(mix(0.15 + f * 0.046, raised, mortar), 0.371 + 0.129 * shell * rim + 0.154 * mortar, 0.18 + rim * (0.57 + 0.16 * cos(ringId)), 0.56);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 5.031;
    var orbit: vec2f = vec2f(0.18 * cos(track), 0.105 * sin(track));
    var p: vec2f = rot(q * (1.0 - 0.080 * drive * cos(t)), -rotation * PI / 180.0 + 0.065 * drive * sin(track)) / zoom;
    p += rot(orbit, 2.376) * drive;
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
