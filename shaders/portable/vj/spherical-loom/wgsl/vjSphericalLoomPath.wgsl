@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32) -> vec3f {
    var lat: f32 = (1.064 + 0.303 * sin(4.0 * t)) * sin(5.0 * a + 3.0 * t);
    var r: f32 = (0.77 + 0.072 * bass) * cos(lat);
    var q: vec3f = vec3f(r * cos(a + mid + 2.0 * t), 0.799 * sin(lat), r * sin(a + mid + 2.0 * t));
    q = vec3f(q.x, rot(q.yz, 0.48 * cos(3.0 * t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 108.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t), 1.0);
}
