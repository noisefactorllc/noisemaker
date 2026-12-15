@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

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

fn turn(q: vec3f, yaw: f32, pitch: f32) -> vec3f {
    var v: vec2f = rot(q.xz, yaw);
    return vec3f(v.x, rot(vec2f(q.y, v.y), pitch));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ray: vec3f = normalize(vec3f(p, 1.86));
    var yaw: f32 = 0.67 * sin(t) + 0.241 * cos(3.0 * t + mid);
    var o: vec3f = turn(vec3f(0.38 * sin(2.0 * t), -0.21 - 0.34 * cos(t), -3.03), yaw, 0.32 + 0.321 * sin(2.0 * t));
    var d: vec3f = turn(ray, yaw, 0.32 + 0.321 * sin(2.0 * t));
    var col: vec3f = drift(ray * vec3f(1.8, 0.68, 1.17), t, 0.067) * 0.238;
    // Accumulate iridescence through the curved bell and the spiral of tentacles.
    var tr: f32 = 1.0;
    var light: vec3f = vec3f(0.0);
    var wave: f32 = 0.59 + 0.13 * sin(3.0 * t) + 0.27 * bass;
    // The bell and curling arms have compact support. Skip empty space
    // before evaluating either set of angular harmonics.
    var radialLimit: f32 = wave + 0.62;
    for (var i: i32 = 0; i < 61; i++) {
        var z: f32 = 1.43 + 0.048 * f32(i);
        var q: vec3f = o + z * d;
        if (q.y > 1.38 || q.y < -1.89 || dot(q.xz, q.xz) > radialLimit * radialLimit) { continue; }
        var a: f32 = atan2(q.x, q.z + 0.00001);
        var ring: f32 = length(q.xz);
        var lip: f32 = wave + 0.06 * cos(11.0 * a + 2.0 * t + 2.1 * q.y);
        var cap: f32 = length(vec2f(ring, 1.38 * q.y)) - lip;
        var skin: f32 = bell(21.0 * cap) * smoothstep(-0.18, 0.018, q.y);
        var threads: f32 = crest(cos(16.0 * a + 2.7 * q.y));
        var y: f32 = min(q.y, 0.0);
        var trail: vec2f = q.xz + y * vec2f(0.267 * cos(4.2 * y + t), 0.232 * sin(4.7 * y + t));
        var az: f32 = atan2(trail.y, trail.x + 0.00001);
        var arm: f32 = length(trail) - (wave + 0.21 * sin(3.1 * y + 2.0 * t)) * exp(0.69 * y);
        var vein: f32 = 0.11 * sin(6.0 * az + 4.71 * y - t);
        var silk: f32 = bell(581.0 * (arm * arm + vein * vein)) * (1.0 - smoothstep(-0.16, 0.0, q.y)) * smoothstep(-1.87, -1.24, q.y);
        var core: f32 = bell(7.71 * length(q - vec3f(0.0, 0.17, 0.0)));
        var support: f32 = 1.0 - smoothstep(radialLimit - 0.26, radialLimit, ring);
        support *= smoothstep(-1.89, -1.47, q.y) * (1.0 - smoothstep(0.87, 1.38, q.y));
        var density: f32 = skin * (0.044 + threads * 0.084) + 0.261 * silk + 0.47 * core;
        density *= support;
        var ink: vec3f = pigment(0.186 + 0.187 * sin(a * 3.0 + 3.2 * y + t));
        ink += pigment(0.941) * (0.39 + 0.77 * threads + 0.31 * mid);
        var pulse: f32 = crest(cos(11.0 * q.y + 3.0 * t + az * 2.0));
        light += tr * density * (ink * (1.18 + 0.86 * pulse) + vec3f((0.47 + treble) * (pulse + threads)));
        tr *= 1.0 - min(0.79, density);
    }
    col = col * tr + light + pigment(0.171) * 0.071 * bell(2.61 * length(p));
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
