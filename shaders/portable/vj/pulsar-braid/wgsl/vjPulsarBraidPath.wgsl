@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var turn: f32 = 7.0 * a + 5.0 * t + 0.5 * TAU * side;
    var r: f32 = 0.618 + (0.139 + 0.064 * cos(4.0 * t) + 0.073 * bass) * cos(turn);
    var q: vec3f = vec3f(rot(vec2f(r, 0.0), a), (0.212 + mid * 0.146) * sin(turn));
    q = vec3f(q.x, rot(q.yz, 0.21 + 0.86 * sin(3.0 * t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var side: f32 = coord.y;
    var intervals: f32 = 67.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t, side), 1.0);
}
