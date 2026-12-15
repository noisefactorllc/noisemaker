@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32) -> vec3f {
    var h: f32 = 7.0 * a + 4.0 * t;
    var open: f32 = 0.5 + 0.5 * cos(4.0 * t);
    var arms: vec2f = rot(vec2f((0.52 + 0.249 * open + 0.092 * bass) * cos(h), 0.438 - 0.24 * open), a + mid + t);
    var q: vec3f = vec3f(arms, (0.64 - 0.27 * open) * sin(h));
    q = vec3f(q.x, rot(q.yz, 0.55 + 0.57 * sin(2.0 * t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 103.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t), 1.0);
}
