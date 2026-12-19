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

fn bell(x: f32) -> f32 {
    return exp(-x * x);
}

fn pulse(x: f32) -> f32 {
    return 0.5 + 0.5 * cos(x);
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
    var q: vec2f = rot(p - vec2f(0.31, -0.22), -0.41 + 0.11 * drive * sin(t));
    q.y *= 1.31 + 0.15 * drive * sin(t);
    var r: f32 = length(q);
    var a: f32 = atan2(q.y, q.x + 0.00001);
    var fleck: f32 = fbm(p * 5.1);
    var under: vec2f = rot(p + vec2f(1.38, -0.84), 0.61) * vec2f(1.0, 1.23);
    var rs: f32 = length(under);
    var holes: f32 = bell(7.4 * cell(rs * 12.0)) * pulse(74.0 * atan2(under.y, under.x + 0.00001));
    var back: f32 = 0.084 + 0.11 * fleck + 0.032 * noise2(p * 23.0) + (0.165 - 0.084 * holes) * smoothstep(0.0, 0.078, 0.95 - rs);
    var rr: f32 = r + 0.004 * noise2(q * 7.0) + 0.011 * drive * sin(5.0 * a + t) * smoothstep(0.18, 1.37, r);
    var row: f32 = rr * 11.4;
    var rn: f32 = max(1.0, floor(row + 0.5));
    var divisions: f32 = 6.0 * rn;
    var lane: f32 = a * divisions / TAU + 0.14 * row + 0.1 * sin(a * 6.0);
    var radius: f32 = 0.185 + 0.17 * shape + drive * 0.044 * cos(8.0 * r - t);
    var sub: vec2f = vec2f(cell(row), cell(lane));
    var pore: f32 = length(sub);
    var crossbar: f32 = bell(7.0 * cell(0.5 * lane)) * bell(6.0 * cell(row + 0.5));
    var localAperture: f32 = clamp(px() * 7.42, 0.049, 0.201);
    var hole: f32 = (1.0 - smoothstep(radius - localAperture, radius + localAperture, pore)) * smoothstep(0.1, 0.18, r) * (1.0 - smoothstep(1.28, 1.31, r));
    var rowGap: f32 = 1.0 - smoothstep(0.38, 0.495, abs(sub.x));
    var waffle: f32 = bell(13.0 * (pore - radius - 0.03)) * rowGap;
    hole *= rowGap;
    crossbar *= rowGap;
    var rosette: f32 = bell(7.0 * r) * (0.51 + 0.31 * pulse(a * 7.0));
    var mantle: f32 = bell(7.7 * (r - 1.22));
    var cap: f32 = 0.517 - 0.096 * q.y + 0.157 * (1.0 - min(1.0, r * r * 0.52)) + 0.11 * rosette + 0.049 * mantle;
    var lip: f32 = bell(33.0 * (rr - 1.37));
    var reed: f32 = mix(pulse(a * 156.0), 0.5, smoothstep(0.008, 0.034, px()));
    var spine: f32 = bell(54.0 * (rr - 1.435)) * (0.32 + 0.68 * reed);
    var field: f32 = cap - 0.151 * hole + 0.031 * waffle + 0.012 * crossbar + 0.089 * lip + 0.05 * spine;
    var body: f32 = 1.0 - smoothstep(1.427, 1.483, rr + 0.02 * (1.0 - reed));
    var high: f32 = mix(back, field, body);
    return vec4f(high, mix(0.27 + fleck * 0.19, 0.72 - 0.33 * hole + 0.13 * lip - 0.09 * q.y - 0.09 * mantle, body), 0.22 + 0.48 * body + 0.17 * pulse(6.0 * a), 0.59 - 0.34 * body);
}

fn renderAt(coord: vec2f) -> vec4f {
    var t: f32 = cycle();
    // At rest the phase slider selects an exact frame of the default loop.
    var drive: f32 = motion;
    if (motion == 0.0) { drive = 0.75; }
    var uv: vec2f = (2.0 * coord - fullResolution) / fullResolution.y;
    var q: vec2f = uv + uv * (0.012 * dot(uv, uv));
    var track: f32 = t + 1.935;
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
