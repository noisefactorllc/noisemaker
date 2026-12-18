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

fn turn(q: vec3f, yaw: f32, pitch: f32) -> vec3f {
    var v: vec2f = rot(q.xz, yaw);
    return vec3f(v.x, rot(vec2f(q.y, v.y), pitch));
}

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
fn jewel(under: vec4f, origin: vec3f, ray: vec3f, centre: vec3f, axis: vec3f, across: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    var w: vec3f = cross(axis, across);
    var p: vec3f = origin - centre;
    // The longest semi-axis bounds the whole surface. Reject rays
    // outside that sphere before entering the ellipsoid frame.
    var miss: vec3f = cross(p, ray);
    var bound: f32 = max(radii.x, max(radii.y, radii.z));
    if (dot(miss, miss) > bound * bound) { return under; }
    var perpendicular: vec3f = cross(ray, axis);
    var gap: f32 = dot(p, perpendicular);
    var minor: f32 = max(radii.y, radii.z);
    if (gap * gap > dot(perpendicular, perpendicular) * minor * minor) { return under; }
    var ro: vec3f = vec3f(dot(p, axis), dot(p, across), dot(p, w)) / radii;
    var rd: vec3f = vec3f(dot(ray, axis), dot(ray, across), dot(ray, w)) / radii;
    var inv: f32 = 1.0 / dot(rd, rd);
    var along: f32 = -dot(rd, ro) * inv;
    if (along <= 0.0) { return under; }
    var foot: vec3f = ro + along * rd;
    var disc: f32 = 1.0 - dot(foot, foot);
    if (disc <= 0.0) { return under; }
    var chord: f32 = sqrt(disc * inv);
    var depth: f32 = along - chord;
    if (depth > under.w || depth < 0.0) { return under; }
    var uv: vec3f = foot - chord * rd;
    var local: vec3f = uv / radii;
    var n: vec3f = normalize(local.x * axis + local.y * across + local.z * w);
    var facing: f32 = max(0.0, -dot(n, ray));
    var r: vec3f = reflect(ray, n);
    var view: f32 = 1.0 - facing;
    var bend: f32 = dot(uv, vec3f(2.73, 6.12, 1.82));
    var braid: f32 = sin(3.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(8.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(19.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (1.206 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4f(metal, depth);
}

fn bead(under: vec4f, o: vec3f, d: vec3f, centre: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    return jewel(under, o, d, centre, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), radii, tint, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ray: vec3f = normalize(vec3f(p, 2.33));
    var rayEye: vec3f = vec3f(0.19 * sin(2.0 * t), 0.69, -3.37);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.37);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var turnAngle: f32 = 0.555 * sin(t);
    var o: vec3f = turn(rayEye, turnAngle, -0.13 + 0.18 * cos(t));
    var d: vec3f = turn(ray, turnAngle, -0.13 + 0.18 * cos(t));
    // Split the shafts through moving water above the open shell.
    var depth: f32 = max(0.27, 1.79 - ray.y * 2.53);
    var u: f32 = (p.x + 0.71 * sin(t)) / depth;
    var noise: f32 = cascade(ray * vec3f(4.1, 5.4, 1.1), t);
    var shaft: f32 = cos(14.0 * u + 2.31 * sin(7.3 * u + t) + 1.23 * noise);
    var caustic: f32 = crest(cos(37.0 * u + 3.23 * shaft + 3.7 * noise + t));
    var sky: vec3f = drift(ray * vec3f(1.12, 2.13, 0.71), t, 0.621) * 0.61;
    sky += (pigment(0.843) + vec3f(0.16)) * (0.068 + 0.064 * shaft + 0.37 * caustic * bell(noise * 2.1)) / (depth * depth + 0.31);
    var hit: vec4f = vec4f(sky, 99.0);
    if (length(cross(o - vec3f(0.0, 0.911, 0.37), d)) < 2.43) {
        for (var i: i32 = 0; i < 31; i++) {
            var k: f32 = f32(i) - 15.0;
            var a: f32 = 0.087 * k;
            var fan: f32 = 0.636 * cos(a) + 0.084 * sin(2.0 * t + a);
            var axis: vec3f = vec3f(sin(a) * cos(fan), cos(a) * cos(fan), sin(fan));
            var side: vec3f = vec3f(cos(a), -sin(a), 0.0);
            var size: f32 = 1.092 - 0.00217 * k * k + 0.077 * bass;
            var centre: vec3f = axis * size + vec3f(0.0, 0.0, 0.33 * cos(2.0 * a));
            hit = jewel(hit, o, d, centre, axis, side, vec3f(size, 0.128, 0.106), 0.895 + 0.112 * cos(4.0 * a - t), t);
        }
    }
    // The mantle folds up in front of the lower rim of the pearl.
    if (length(cross(o - vec3f(0.0, 0.19, -0.61), d)) < 1.57) {
        for (var i: i32 = 0; i < 24; i++) {
            var k: f32 = f32(i) - 11.5;
            var a: f32 = k * 0.111;
            var rise: f32 = 0.24 + 0.17 * sin(t + a);
            var axis: vec3f = vec3f(sin(a) * cos(rise), sin(rise), -cos(a) * cos(rise));
            var side: vec3f = vec3f(cos(a), 0.0, sin(a));
            hit = jewel(hit, o, d, 0.63 * axis, axis, side, vec3f(0.68, 0.124, 0.087), 0.781 + 0.12 * cos(7.0 * a + t), t);
        }
    }
    var centre: vec3f = vec3f(0.46 * sin(2.0 * t), 0.821 + 0.119 * cos(3.0 * t), -0.287 - 0.21 * mid);
    var pearl: vec4f = bead(hit, o, d, centre, vec3f(0.447 + 0.1 * bass), 0.918, t);
    var col: vec3f = hit.rgb;
    if (hit.w < 99.0) {
        var offset: vec3f = centre - (o + d * hit.w);
        var distanceSquared: f32 = dot(offset, offset);
        var radius: f32 = 0.447 + 0.1 * bass;
        var contact: f32 = clamp(radius * radius / max(0.001, distanceSquared), 0.0, 1.0);
        col *= 1.0 - 0.81 * contact;
        col += pigment(0.138) * (0.17 + 0.34 * treble) * contact * (1.0 - contact);
    }
    if (pearl.w < hit.w) {
        var n: vec3f = normalize(o + d * pearl.w - centre);
        var refl: vec3f = reflect(d, n);
        var lobe: f32 = crest(dot(refl, normalize(vec3f(-0.437, 0.661, -0.42))));
        var light: f32 = 0.46 + 0.28 * n.y - 0.21 * n.x;
        col = light * (vec3f(0.89) + 0.32 * pigment(0.87 + 0.42 * refl.y)) + vec3f(1.9 * lobe);
        col += pearl.rgb * 0.17 + 0.23 * drift(refl, t, 0.83);
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
