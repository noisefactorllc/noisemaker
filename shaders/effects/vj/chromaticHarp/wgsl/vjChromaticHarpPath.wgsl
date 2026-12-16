@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var s: f32 = a / TAU;
    var x: f32 = (2.14 + 0.37 * bass + 0.23 * cos(3.0 * t)) * (s - 0.5);
    var bow: f32 = 0.18 * sin(5.1 * s - 4.0 * t);
    var y: f32 = mix(-0.476 - 0.1 * sin(s * 3.14) + bow, 0.19 + 0.4 * s - bow, side);
    var twist: f32 = 2.0 * side - 1.0;
    var q: vec3f = vec3f(x + twist * 0.176 * sin(3.28 * s - 3.0 * t), y, 0.41 * cos(3.56 * s + 3.0 * t + mid) * twist);
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var side: f32 = coord.y;
    var intervals: f32 = 21.0;
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    if (coord.x >= 22.0) {
        angle = TAU * (coord.x - 22.0) / 17.0;
    }
    return vec4f(pathPoint(angle, t, side), 1.0);
}
