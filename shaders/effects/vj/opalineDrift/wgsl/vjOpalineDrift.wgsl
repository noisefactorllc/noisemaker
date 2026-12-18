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
    var ray: vec3f = normalize(vec3f(p, 2.23));
    var rayEye: vec3f = vec3f(0.38 * sin(2.0 * t), -0.21 - 0.34 * cos(t), -3.03);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.03);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var yaw: f32 = 0.67 * sin(t) + 0.241 * cos(3.0 * t + mid);
    var o: vec3f = turn(rayEye, yaw, 0.32 + 0.321 * sin(2.0 * t));
    var d: vec3f = turn(ray, yaw, 0.32 + 0.321 * sin(2.0 * t));
    var col: vec3f = drift(ray * vec3f(1.8, 0.68, 1.17), t, 0.067) * 0.238;
    var beam: f32 = (p.x + 0.93 * cos(t)) / max(0.37, 1.78 - p.y);
    var haze: f32 = cascade(ray * vec3f(3.7, 1.4, 2.3), t);
    var filament: f32 = crest(cos(11.7 * beam + 2.7 * haze + 1.77 * sin(5.1 * beam + t)));
    col += pigment(0.914 + 0.087 * haze) * (0.17 + 0.66 * filament) * bell(1.07 * (1.36 - p.y));
    // Accumulate iridescence through the curved bell and the spiral of tentacles.
    var tr: f32 = 1.0;
    var light: vec3f = vec3f(0.0);
    var wave: f32 = 0.59 + 0.13 * sin(3.0 * t) + 0.27 * bass;
    // The bell and curling arms have compact support. Skip empty space
    // before evaluating either set of angular harmonics.
    var radialLimit: f32 = wave + 0.62;
    // Bound the integration interval by the cylinder, retaining the sample grid.
    var den: f32 = max(0.0000001, dot(d.xz, d.xz));
    var centre: f32 = -dot(o.xz, d.xz) / den;
    var nearPoint: vec2f = o.xz + centre * d.xz;
    var delta: f32 = radialLimit * radialLimit - dot(nearPoint, nearPoint);
    var span: f32 = sqrt(max(0.0, delta) / den);
    var first: i32 = i32(clamp(floor((centre - span - 1.43) / 0.048), 0.0, 61.0));
    var last: f32 = min(4.85, centre + span);
    if (delta < 0.0) { last = 0.0; }
    // Clip the cylinder against the vertical extent of the volume as well.
    if (abs(d.y) > 0.00001) {
        var low: f32 = (-1.89 - o.y) / d.y;
        var high: f32 = (1.38 - o.y) / d.y;
        first = max(first, i32(clamp(floor((min(low, high) - 1.43) / 0.048), 0.0, 72.0)));
        last = min(last, max(low, high));
    }
    var tissue: vec3f = pigment(0.841) * (0.23 + 0.39 * mid);
    var heartLight: vec3f = pigment(0.204) * (0.96 + bass);
    for (var i: i32 = first; i < 72; i++) {
        var z: f32 = 1.43 + 0.048 * f32(i);
        if (z > last) { break; }
        var q: vec3f = o + z * d;
        if (q.y > 1.38 || q.y < -1.89 || dot(q.xz, q.xz) > radialLimit * radialLimit) { continue; }
        var ring: f32 = length(q.xz);
        var support: f32 = 1.0 - smoothstep(radialLimit - 0.26, radialLimit, ring);
        support *= smoothstep(-1.89, -1.47, q.y) * (1.0 - smoothstep(0.87, 1.38, q.y));
        var offset: vec3f = q - vec3f(0.0, 0.17, 0.0);
        var heart: f32 = 0.146 / (1.0 + 41.0881 * dot(offset, offset));
        var shell: f32 = 0.0;
        var tails: f32 = 0.0;
        var radiance: vec3f = heartLight * heart;
        var a: f32 = atan2(q.x, q.z + 0.00001);
        var radial: f32 = smoothstep(0.027, 0.26, ring);
        var colour: f32 = radial * sin(a * 3.0 + 3.2 * min(0.0, q.y) + t);
        var ink: vec3f = pigment(0.123 + 0.16 * colour) + tissue;
        // Only the translucent lip overlaps the first turn of the helix.
        if (q.y > -0.29) {
            var lip: f32 = wave + 0.06 * cos(11.0 * a + 2.0 * t + 2.1 * q.y) * radial;
            var cap: f32 = length(vec2f(ring, 1.38 * q.y)) - lip;
            var skin: f32 = bell(21.0 * cap) * smoothstep(-0.18, 0.018, q.y);
            var threads: f32 = crest(cos(16.0 * a + 2.7 * q.y + 0.51 * sin(t))) * radial;
            var normal: vec3f = vec3f(q.x, 1.9044 * q.y, q.z);
            var rim: f32 = bell(4.6 * dot(d, normal) / max(length(normal), 0.01));
            var edge: f32 = bell(44.0 * cap) * bell(16.0 * q.y) * smoothstep(-0.29, -0.12, q.y);
            shell = skin * (0.041 + 0.16 * threads + 0.126 * rim) + 0.18 * edge;
            var nacre: vec3f = ink * (0.53 + 0.93 * rim) + vec3f(0.18, 0.57, 0.93) * (threads + edge) * (1.43 + treble);
            radiance += shell * nacre;
        }
        if (q.y < 0.0) {
            var y: f32 = q.y;
            var trail: vec2f = q.xz + y * vec2f(0.267 * cos(4.2 * y + t), 0.232 * sin(4.7 * y + t));
            var az: f32 = atan2(trail.y, trail.x + 0.00001);
            var arm: f32 = length(trail) - (wave + 0.21 * sin(3.1 * y + 2.0 * t)) * exp(0.69 * y);
            var vein: f32 = 0.153 * sin(6.0 * az + 4.71 * y - t) * smoothstep(0.016, 0.142, length(trail));
            var silk: f32 = bell(581.0 * (arm * arm + vein * vein));
            tails = 0.37 * silk * (1.0 - smoothstep(-0.16, 0.0, y)) * smoothstep(-1.87, -1.24, y);
            var pulse: f32 = crest(cos(11.0 * y + 3.0 * t + 2.0 * az)) * smoothstep(0.03, 0.24, length(trail));
            radiance += tails * (ink * (0.87 + 0.98 * pulse) + vec3f((0.29 + treble) * pulse));
        }
        var density: f32 = (shell + tails + heart) * support;
        light += tr * support * radiance;
        tr *= 1.0 - min(0.79, density);
    }
    col = col * tr + light + pigment(0.171) * 0.071 * bell(2.61 * length(p));
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
