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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

fn terrain(v: vec2f, t: f32) -> f32 {
    var q: vec2f = v;
    var h: f32 = 0.0;
    var s: f32 = 0.52;
    for (var i: i32 = 0; i < 5; i++) {
        var x: f32 = sin(q.x) * cos(q.y) + 0.39 * sin(1.86 * q.y + sin(q.x * 0.74));
        h += s * (1.0 - abs(x));
        q = vec2f(1.38 * q.x + 1.12 * q.y, -1.12 * q.x + 1.38 * q.y) + vec2f(10.64, 2.74);
        s *= 0.499;
    }
    var bank: f32 = smoothstep(0.12, 3.49, abs(v.x - 0.86 * sin(v.y * 0.61 + 0.43 * sin(t))));
    return 0.11 * h + (2.84 + 0.48 * bass) * h * h * bank - 0.17;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.74 * sin(t), 0.84 + 0.113 * cos(t), -3.2 + 1.41 * cos(t));
    var rd: vec3f = normalize(vec3f(p.x, p.y - 0.117, 1.39));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.3);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var sun: vec3f = normalize(vec3f(0.39 * cos(t), 0.237 + 0.11 * sin(t), 1.0));
    var halo: f32 = length(rd - sun);
    var col: vec3f = drift(rd, t, 0.61) * 0.41;
    // Trace the folds of a luminous curtain through the sky above the valley.
    if (ro.y + 10.58 * rd.y > 1.46) {
        for (var j: i32 = 0; j < 24; j++) {
            var k: f32 = 1.38 + 0.4 * f32(j);
            var pos: vec3f = ro + rd * k;
            if (pos.y <= 1.46) { continue; }
            var path: f32 = pos.z + 1.3 * sin(1.83 * pos.x - t) + 0.57 * sin(pos.x * 3.31 + t * 2.0) - (2.3 + 1.61 * mid);
            var height: f32 = pos.y - 2.41 - 0.71 * sin(0.8 * pos.x + t);
            var streak: f32 = 0.53 + 0.376 * cos(16.0 * pos.x + 0.67 * pos.y - 3.0 * t);
            var veil: f32 = bell(2.27 * path) * smoothstep(-0.24, 0.113, height) * exp(-max(height, 0.0) * 0.67);
            col += (pigment(0.071 + height * 0.113) + vec3f(0.047)) * veil * (0.51 + streak * (0.531 + treble));
        }
    }
    var z: f32 = 0.12;
    var err: f32 = 1.0;
    var previous: f32 = z;
    // Bound the crest by the sum of the terrain amplitudes and its square.
    var ceiling: f32 = 0.11 * 1.007 + (2.84 + 0.48 * bass) * 1.015 - 0.17;
    for (var i: i32 = 0; i < 69; i++) {
        var pos: vec3f = ro + z * rd;
        if (z > 32.0 || pos.y > ceiling) { break; }
        err = pos.y - terrain(pos.xz, t);
        if (err < 0.0) { break; }
        previous = z;
        z += max(0.051 + 0.013 * z, 0.39 * err);
    }
    if (err < 0.0) {
        for (var j: i32 = 0; j < 6; j++) {
            var probe: f32 = 0.5 * (previous + z);
            var pos: vec3f = ro + probe * rd;
            if (pos.y < terrain(pos.xz, t)) { z = probe; } else { previous = probe; }
        }
        var pos: vec3f = ro + z * rd;
        var q: vec2f = pos.xz;
        var ep: vec2f = vec2f(0.003 + 1.12 * z / (resolution.y * zoom), 0.0);
        var n: vec3f = normalize(vec3f(terrain(q - ep, t) - terrain(q + ep, t), 2.0 * ep.x, terrain(q - ep.yx, t) - terrain(q + ep.yx, t)));
        var r: vec3f = reflect(rd, n);
        var light: f32 = max(0.0, dot(n, sun));
        var spark: f32 = crest(dot(r, sun));
        var grit: f32 = cascade(pos * 4.6, t);
        var snow: f32 = smoothstep(0.49, 1.31, n.y * 0.78 + pos.y + grit * 0.24);
        var ice: f32 = crest(sin(q.x * 7.0 + 6.0 * q.y + 7.18 * grit));
        var surface: vec3f = pigment(0.28 + 0.051 * grit) * (0.19 + 0.47 * light + 0.213 * snow);
        surface += vec3f(0.58, 0.81, 0.97) * snow * (0.183 + 0.63 * light);
        surface += pigment(0.111 + 0.119 * r.y) * (0.93 * spark + 0.29 * ice * (0.36 + treble)) * (1.0 - snow);
        col = mix(col, surface, exp(-0.053 * z));
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
