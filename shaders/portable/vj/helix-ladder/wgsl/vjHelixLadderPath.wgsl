@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var twist: f32 = a * (2.21 + 0.64 * mid + 0.39 * sin(3.0 * t)) + 4.0 * t + side * 0.5 * TAU;
    var rise: f32 = a / TAU - 0.5;
    var bend: f32 = 0.29 * sin(1.24 * a - 3.0 * t);
    var broad: f32 = 0.31 + 0.137 * bass + 0.065 * cos(a - 4.0 * t);
    var q: vec3f = vec3f(bend + broad * cos(twist), 1.398 * rise, 0.409 * sin(twist));
    q = vec3f(rot(q.xy, 0.58 * cos(2.0 * t) + 0.29), q.z);
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var side: f32 = coord.y;
    var intervals: f32 = 47.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    if (coord.x >= 48.0) {
        angle = TAU * (coord.x - 48.0) / 18.0;
    }
    return vec4f(pathPoint(angle, t, side), 1.0);
}
