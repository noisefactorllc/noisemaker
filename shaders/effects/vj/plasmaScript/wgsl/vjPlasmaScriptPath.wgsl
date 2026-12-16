@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn pathPoint(a: f32, t: f32) -> vec3f {
    var bow: f32 = 5.0 * a + 3.0 * t + 0.48 * sin(2.0 * a - t);
    var x: f32 = 1.19 * cos(a) + (0.28 + 0.114 * mid) * cos(bow);
    var y: f32 = 0.34 * sin(a + 0.51 * sin(2.0 * t)) + (0.29 + 0.114 * bass) * sin(bow);
    var z: f32 = 0.58 * cos(3.0 * a - 2.0 * t) + 0.26 * sin(bow);
    return vec3f(vec2f(x, y) * (1.0 + 0.114 * z), z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var intervals: f32 = 80.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    return vec4f(pathPoint(angle, t), 1.0);
}
