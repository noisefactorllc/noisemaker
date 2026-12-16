@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32) -> vec3f {
    var twist: f32 = 3.0 * a + 4.0 * t;
    var lobe: f32 = 0.222 + 0.086 * sin(3.0 * t) + 0.082 * bass;
    var r: f32 = 0.579 + lobe * cos(twist);
    var q: vec3f = vec3f(rot(vec2f(r, 0.0), 2.0 * a + 0.95 * mid + t), (0.32 + 0.139 * cos(4.0 * t)) * sin(twist));
    q = vec3f(q.x, rot(q.yz, 0.28 + 0.72 * sin(2.0 * t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 84.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t), 1.0);
}
