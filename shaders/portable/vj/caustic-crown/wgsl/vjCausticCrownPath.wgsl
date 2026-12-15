@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pathPoint(a: f32, t: f32, side: f32) -> vec3f {
    var crest: f32 = ridge(cos(7.0 * a - 4.0 * t));
    var arch: f32 = 0.5 + 0.5 * cos(3.0 * a + 3.0 * t);
    var r: f32 = mix(0.809 + 0.066 * sin(4.0 * t), 0.956 + 0.117 * crest, side);
    var y: f32 = mix(-0.31 + 0.041 * arch, 0.047 + (0.29 + 0.193 * arch + 0.111 * bass) * crest, side);
    var q: vec3f = vec3f(r * cos(a), y, r * sin(a) * 0.666);
    q = vec3f(q.x, rot(q.yz, 0.14 + 0.58 * sin(2.0 * t) + 0.316 * mid));
    var perspective: f32 = 3.3 / (3.3 - q.z);
    return vec3f(q.xy * perspective, q.z);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var t: f32 = TAU * fract(time + phase);
    var coord: vec2f = floor(position.xy);
    var side: f32 = coord.y;
    var intervals: f32 = (46.0 + 38.0 * side);
    var u: f32 = min(coord.x, intervals) / intervals;
    var angle: f32 = TAU * u;
    if (coord.x >= 85.0) {
        angle = (TAU * (coord.x - 85.0) + 4.0 * t) / 7.0;
    }
    return vec4f(pathPoint(angle, t, side), 1.0);
}
