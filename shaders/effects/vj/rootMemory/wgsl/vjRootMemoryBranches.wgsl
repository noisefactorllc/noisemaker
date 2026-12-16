@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn turn(q: vec3f, yaw: f32, pitch: f32) -> vec3f {
    var v: vec2f = rot(q.xz, yaw);
    return vec3f(v.x, rot(vec2f(q.y, v.y), pitch));
}

// Store each branch's centre, axis and bud once per frame. A single
// row keeps integer addressing identical on both renderers.
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var x: i32 = i32(position.x);
    var i: i32 = 1 + x / 3;
    var t: f32 = TAU * fract(time + phase);
    // The same low bits choose a common path to the parent joint.
    var address: i32 = i;
    var root: vec3f = vec3f(0.0);
    var axis: vec3f = vec3f(0.0, 1.0, 0.0);
    var size: f32 = 0.437;
    var k: f32 = 0.0;
    for (var j: i32 = 0; j < 6; j++) {
        if (address <= 1) { break; }
        root += axis * size;
        var side: f32 = 2.0 * f32(address % 2) - 1.0;
        var branch: vec3f = vec3f(rot(axis.xy, side * (0.784 + 0.163 * bass + 0.181 * sin(t + k))), axis.z);
        var az: vec2f = rot(branch.xz, 0.97 + 0.29 * cos(t + k + side));
        axis = vec3f(az.x, branch.y, az.y);
        size = (0.689 + 0.073 * sin(2.0 * t - 1.31 * k + side)) * exp(-0.267 * k);
        address = address / 2;
        k += 1.0;
    }
    var pos: vec3f = root + axis * size * 0.5;
    var yaw: f32 = t + 0.36 * mid;
    var a: vec3f = turn(axis, yaw, 0.0);
    var centre: vec3f = turn(pos, yaw, 0.0);
    var end: vec3f = centre + a * size * 0.5;
    var pulse: f32 = 0.51 + 0.41 * cos(5.0 * end.y - 3.0 * t + end.x);
    var result: vec4f = vec4f(centre, size);
    if (x % 3 == 1) { result = vec4f(a, k); }
    if (x % 3 == 2) { result = vec4f(end, pulse); }
    return result;
}
