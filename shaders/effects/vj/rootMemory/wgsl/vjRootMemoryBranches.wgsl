@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;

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
        var branch: vec3f = vec3f(rot(axis.xy, side * (0.784 + 0.163 * 0.18f + 0.204 * sin(t - 0.87 * k + 0.51 * sin(2.0 * t + side - 1.47 * k)))), axis.z);
        var fan: f32 = smoothstep(0.0, 2.0, k);
        var azimuth: f32 = 0.37 + fan * (0.32 + 0.28 * side) + (0.16 + 0.38 * fan) * cos(t - 1.27 * k + side * 1.13);
        var az: vec2f = rot(branch.xz, azimuth);
        axis = vec3f(az.x, branch.y, az.y);
        size = (0.674 + 0.088 * sin(2.0 * t - 1.31 * k + side + 0.89 * sin(t - 0.73 * k))) * exp(-0.267 * k);
        address = address / 2;
        k += 1.0;
    }
    // Bend both endpoints with the same height law so adjoining forks meet.
    // Compression preserves the length bounds used by the direct and reflected rays.
    var tip: vec3f = root + axis * size;
    var rise: vec2f = max(vec2f(0.0), vec2f(root.y, tip.y) - vec2f(1.02));
    var bend: vec2f = 0.52 * rise * rise / (rise + vec2f(0.136));
    root.y -= bend.x;
    tip.y -= bend.y;
    size = length(tip - root);
    axis = (tip - root) / size;
    var pos: vec3f = 0.5 * (root + tip);
    var yaw: f32 = 0.18 * sin(t) + 0.36 * 0.24f;
    var a: vec3f = turn(axis, yaw, 0.0);
    var centre: vec3f = turn(pos, yaw, 0.0);
    var end: vec3f = centre + a * size * 0.5;
    var pulse: f32 = 0.51 + 0.41 * cos(5.0 * end.y - 3.0 * t + end.x);
    var result: vec4f = vec4f(centre, size);
    if (x % 3 == 1) { result = vec4f(a, k); }
    if (x % 3 == 2) { result = vec4f(end, pulse); }
    return result;
}
