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
    return 0.49 * h + (2.37 + 0.36 * bass) * bank * h * h - 0.46;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.74 * sin(t), 1.06 + 0.23 * sin(2.0 * t), -3.2 + 1.41 * cos(t));
    var rd: vec3f = normalize(vec3f(p.x, p.y - 0.239, 1.39));
    var sun: vec3f = normalize(vec3f(0.39 * cos(t), 0.237 + 0.11 * sin(t), 1.0));
    var halo: f32 = length(rd - sun);
    var cloud: f32 = cascade(rd * vec3f(2.47, 8.9, 3.0), t);
    var col: vec3f = pigment(0.017 + 0.06 * cloud) * (0.31 + cloud * 0.37) + pigment(0.084) * bell(2.68 * halo);
    col += vec3f(1.0, 0.48, 0.16) * (3.43 * bell(9.0 * halo) + 1.6 * bell(21.0 * halo));
    var z: f32 = 0.12;
    var err: f32 = 1.0;
    var previous: f32 = z;
    // Bound the crest by the sum of the terrain amplitudes and its square.
    var ceiling: f32 = 0.49 * 1.007 + (2.37 + 0.36 * bass) * 1.015 - 0.46;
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
        var flow: vec2f = q * vec2f(2.37, 1.72) + vec2f(sin(t), cos(t)) * (0.58 + mid);
        flow += 0.37 * sin(flow.yx * 2.32 + t + grit * 0.38);
        var gap: f32 = abs(sin(flow.x) * cos(flow.y) + 0.318 * sin(3.69 * flow.y + t));
        var crack: f32 = bell((11.7 - 5.3 * bass) * gap);
        var heat: f32 = (0.113 + 2.22 * crack) * exp(-max(pos.y + 0.18, 0.0) * 2.76);
        var surface: vec3f = pigment(0.679 + 0.06 * grit) * (0.049 + 0.113 * light + 0.15 * spark);
        surface += pigment(0.048 + 0.034 * grit) * (heat + light * 0.38 + 0.18 * spark);
        surface += vec3f(1.0, 0.61, 0.13) * heat * heat * (0.41 + 0.51 * treble);
        col = mix(col, surface, exp(-0.039 * z));
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
