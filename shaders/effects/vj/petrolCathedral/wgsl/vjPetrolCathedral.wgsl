@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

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

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn crest(x: f32) -> f32 {
    var u: f32 = clamp(x, 0.0, 1.0);
    var q: f32 = u * u * u;
    return q * q;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Continuous caustics in world space keep the reflected pattern attached.
fn cascade(point: vec3f, t: f32) -> f32 {
    var q: vec3f = point;
    var f: f32 = 0.0;
    var a: f32 = 0.58;
    for (var i: i32 = 0; i < 4; i++) {
        q = q.yzx * 1.73 + sin(q.zxy + t) * 0.91 + vec3f(0.81, 1.39, 2.62);
        f += a * dot(sin(q), cos(q.yzx)) * 0.47;
        a *= 0.56;
    }
    return f;
}

fn drift(d: vec3f, t: f32, tint: f32) -> vec3f {
    var v: vec3f = 2.7 * d + vec3f(0.45 * sin(t), 0.28 * cos(t), 0.48 * sin(2.0 * t));
    var a: f32 = cascade(v, t);
    var b: f32 = cascade(v * 1.86 + a, -t);
    var dust: f32 = bell(5.71 * (d.y + 0.53 * a - 0.27 * b));
    var light: vec3f = pigment(tint + 0.18 * b) * (0.17 + 0.14 * a + 0.48 * dust);
    light += pigment(tint + 0.41 + 0.13 * a) * (0.21 + 0.55 * dust) * (0.34 + b * b);
    for (var i: i32 = 0; i < 3; i++) {
        var k: f32 = f32(i);
        var grid: vec2f = d.xy * (31.0 + 46.0 * k) + vec2f(sin(k + t), cos(t - k)) * (1.21 + k * 0.81);
        var id: vec2f = floor(grid);
        var seed: f32 = fract(dot(id, vec2f(0.43521, 0.7813)) + 0.076 * k);
        var off: vec2f = 0.5 + 0.33 * sin(vec2f(131.0, 248.0) * seed);
        var q: vec2f = fract(grid) - off;
        var sparkle: f32 = crest(cos(41.0 * seed - t));
        light += (vec3f(0.35) + pigment(tint + seed)) * (0.34 + treble) * sparkle * bell(28.0 * length(q));
    }
    return light;
}

fn vault(pos: vec3f, t: f32) -> vec2f {
    // Every rim and stud lies outside the inscribed cylinder.
    var clearance: f32 = 1.173 - length(pos.xy);
    if (clearance > 0.41) { return vec2f(clearance, clearance + 0.19); }
    var k: f32 = floor(pos.z / 1.57 + 0.5);
    var z: f32 = pos.z - k * 1.57;
    var q: vec2f = rot(pos.xy, 0.174 * sin(0.57 * k - t + mid));
    var a: f32 = atan2(q.y, q.x + 0.00001);
    var radius: f32 = length(pos.xy);
    var profile: f32 = 2.039 + 0.393 * sin(3.0 * a - t) + 0.13 * cos(8.0 * a + t);
    var contour: f32 = radius - profile;
    var race: f32 = abs(contour) - 0.132 - 0.064 * bass;
    var hoop: f32 = min(max(race, abs(z) - 0.156), length(vec2f(race, abs(z) - 0.151)) - 0.036);
    var lip: f32 = length(vec2f(contour + 0.294, z + 0.133)) - 0.042;
    var joint: f32 = a - (TAU / 12.0) * floor(a * (12.0 / TAU) + 0.5);
    var stud: f32 = length(vec3f(radius * sin(joint), contour + 0.198, z)) - 0.133;
    var post: f32 = length(vec2f(joint * radius, contour - 0.27)) - 0.061;
    post = max(post, abs(z) - 1.57 * 0.427);
    var surface: f32 = min(min(hoop, lip), min(stud, post));
    var safe: f32 = 1.57 * 0.573 - abs(z);
    var nearby: vec2f = vec2f(min(surface, safe), min(lip, stud));
    return mix(nearby, vec2f(clearance, clearance + 0.19), smoothstep(0.11, 0.41, clearance));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.74 * sin(t), 0.23 * cos(t), -0.71 + 0.68 * cos(t));
    var rd: vec3f = normalize(vec3f(rot(p, 0.138 * sin(t)), 1.31));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var pool: f32 = 0.0;
    var water: f32 = (ro.y + 0.76) / max(0.00001, -rd.y);
    var z: f32 = 0.026;
    var mist: f32 = 0.0;
    var light: f32 = 0.0;
    var s: vec2f = vec2f(1.0);
    var width: f32 = 0.001;
    for (var i: i32 = 0; i < 60; i++) {
        var pos: vec3f = ro + rd * z;
        s = vault(pos, t);
        width = max(0.00092, 0.57 * z / (resolution.y * zoom));
        if (s.x < width || z > 23.0) { break; }
        mist += bell(13.0 * s.x) * s.x;
        light += bell(23.0 * s.y) * s.x;
        var advance: f32 = max(0.0007, s.x * 0.51);
        // Walk the direct ray before reflecting. An arch in front of
        // the water must win even on rays aimed below the horizon.
        if (pool == 0.0 && z + advance >= water) {
            var impact: vec3f = ro + water * rd;
            var q: vec2f = impact.xz;
            var ripple: f32 = sin(q.x * 8.0 + 11.0 * q.y - 5.0 * t) + 0.51 * cos(35.0 * q.y + 2.0 * t);
            var rise: f32 = max(0.001, -rd.y + (0.052 + 0.08 * bass) * ripple);
            rd = normalize(vec3f(rd.x + 0.052 * ripple, rise, rd.z));
            ro = impact - water * rd;
            pool = 1.0;
            z = water;
        } else {
            z += advance;
        }
    }
    var col: vec3f = drift(rd, t, 0.931) * 0.6 + pigment(0.931 + 0.18) * bell(10.0 * length(rd.xy));
    if (z < 23.0 && s.x < width) {
        var pos: vec3f = ro + rd * z;
        var eps: f32 = max(0.001, width * 0.64);
        var e: vec2f = vec2f(eps, -eps);
        // Pair opposite signs before scaling the tetrahedral gradient.
        let sample0: f32 = vault(pos + e.xyy, t).x;
        let sample1: f32 = vault(pos + e.yyx, t).x;
        let sample2: f32 = vault(pos + e.yxy, t).x;
        let sample3: f32 = vault(pos + e.xxx, t).x;
        let raw: vec3f = e.x * vec3f(
            (sample3 - sample1) + (sample0 - sample2),
            (sample3 - sample0) + (sample2 - sample1),
            (sample3 - sample2) + (sample1 - sample0));
        var n: vec3f = raw / max(length(raw), 0.0000001);
        var refl: vec3f = reflect(rd, n);
        var a: f32 = atan2(pos.y, pos.x + 0.00001);
        var rim: f32 = 1.0 - abs(dot(rd, n));
        var etch: f32 = crest(cos(74.0 * a + 11.0 * sin(6.0 * a + 3.0 * pos.z) + 53.0 * pos.z));
        // Fade unresolved engraving into the mean of its half-wave profile.
        etch = mix(0.15625, etch, bell(53.0 * width));
        var fire: f32 = crest(cos(5.0 * a - 3.0 * t + pos.z * 0.812));
        var tint: f32 = 0.931 + 0.155 * sin(4.0 * a + t + 0.812 * pos.z);
        var stamp: f32 = 1.0 - smoothstep(0.003, 0.021, s.y);
        var coat: vec3f = 0.32 * drift(refl, t, tint);
        coat += pigment(tint) * (0.19 + etch * 0.48 + 0.16 * n.y + 0.29 * rim);
        coat += pigment(tint + 0.39) * (0.69 + fire + treble) * stamp;
        coat += vec3f(crest(rim) * 0.36 + crest(cos(5.0 * refl.x + 3.0 * refl.z - t)) * 0.59);
        col = mix(col, coat, exp(-0.056 * z));
    }
    col += pigment(0.931 + 0.16) * mist * 0.163 + pigment(0.931 + 0.39) * light * (0.653 + glow);
    col *= 1.0 - 0.48 * pool;
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
