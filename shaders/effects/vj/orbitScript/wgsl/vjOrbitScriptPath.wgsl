@group(0) @binding(0) var<uniform> time: f32;
@group(0) @binding(1) var<uniform> phase: f32;
@group(0) @binding(2) var<uniform> bass: f32;
@group(0) @binding(3) var<uniform> mid: f32;
@group(0) @binding(4) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(5) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigProject(point: vec3f, focusDistance: f32) -> vec3f {
    let projected = (viewMatrix * vec4f(point * (5.0 / focusDistance), 1.0)).xyz;
    return projected * (focusDistance / 5.0) + vec3f(0.0, 0.0, focusDistance);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn pathPoint(a: f32, t: f32) -> vec3f {
    var sweep: f32 = 1.124 + 0.121 * cos(3.0 * t);
    var q: vec3f = vec3f(sweep * sin(3.0 * a + 2.0 * t), (0.51 + bass * 0.138) * sin(4.0 * a + 0.41 * sin(3.0 * t)), 0.47 * cos(5.0 * a - mid * 1.4 + 3.0 * t));
    q = vec3f(q.x, rot(q.yz, 0.358 + 0.412 * cos(3.0 * t)));
    if (rigChanged()) {
        var projected: vec3f = rigProject(q, 3.3);
        var magnification: f32 = 3.3 / max(0.05, 3.3 - projected.z);
        return vec3f(projected.xy * magnification / rigFov(), projected.z);
    }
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
