@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32) -> vec3f {
    var sweep: f32 = 1.124 + 0.121 * cos(3.0 * t);
    var q: vec3f = vec3f(sweep * sin(3.0 * a + 2.0 * t), (0.51 + bass * 0.138) * sin(4.0 * a + 0.41 * sin(3.0 * t)), 0.47 * cos(5.0 * a - mid * 1.4 + 3.0 * t));
    q = vec3f(q.x, rot(q.yz, 0.358 + 0.412 * cos(3.0 * t)));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 101.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    if (coord.x >= 102.0) {
        var age: f32 = (coord.x - 102.0) / 7.0;
        t = t - 0.076 * age;
        angle = t;
    }
    return vec4f(pathPoint(angle, t), 1.0);
}
