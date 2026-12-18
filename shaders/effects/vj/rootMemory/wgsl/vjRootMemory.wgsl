@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var branchTex: texture_2d<f32>;
@group(0) @binding(11) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(12) var<uniform> viewTanHalfFov: f32;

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

// Compress the long axis of a twig to its radius before the sphere test.
fn twigHit(delta: vec3f, rd: vec3f, a: vec3f, size: f32, k: f32, limit: f32) -> f32 {
    var radius: f32 = 0.147 - 0.009 * k;
    var scale: f32 = radius / 0.58 - 1.0;
    var origin: vec3f = delta + (scale * dot(delta, a)) * a;
    var ray: vec3f = rd + (scale * dot(rd, a)) * a;
    var inv: f32 = 1.0 / dot(ray, ray);
    var centre: f32 = dot(origin, ray) * inv;
    var foot: vec3f = origin - centre * ray;
    var disc: f32 = radius * radius * size * size - dot(foot, foot);
    if (disc <= 0.0) { return limit; }
    var depth: f32 = centre - sqrt(disc * inv);
    if (depth <= 0.0) { return limit; }
    return min(limit, depth);
}

// Resolve a single surface before evaluating its metal and engravings.
fn finishCrown(pos: vec3f, ray: vec3f, index: i32, t: f32) -> vec3f {
    var address: i32 = 3 * (index / 2);
    var axis: vec3f = vec3f(1.0, 0.0, 0.0);
    var across: vec3f = vec3f(0.0, 1.0, 0.0);
    var tint: f32 = 0.857;
    var radii: vec3f = vec3f(1.0);
    var p: vec3f = vec3f(0.0);
    if (index % 2 == 1) {
        var bud: vec4f = textureLoad(branchTex, vec2i(address + 2, 0), 0);
        radii = vec3f(0.033 + 0.021 * treble + 0.023 * bud.w);
        p = pos - bud.xyz;
    } else {
        var origin: vec4f = textureLoad(branchTex, vec2i(address, 0), 0);
        var dir: vec4f = textureLoad(branchTex, vec2i(address + 1, 0), 0);
        axis = dir.xyz;
        var refAxis: vec3f = vec3f(0.0, 0.0, 1.0);
        if (abs(axis.z) > 0.9999) { refAxis = vec3f(1.0, 0.0, 0.0); }
        across = normalize(cross(axis, refAxis));
        var r: f32 = (0.147 - 0.009 * dir.w) * origin.w;
        radii = vec3f(0.58 * origin.w, r, r);
        p = pos - origin.xyz;
        tint = 0.058 + 0.051 * dir.w;
    }
    var w: vec3f = cross(axis, across);
    var uv: vec3f = vec3f(dot(p, axis), dot(p, across), dot(p, w)) / radii;
    var local: vec3f = uv / radii;
    var n: vec3f = normalize(local.x * axis + local.y * across + local.z * w);
    var facing: f32 = max(0.0, -dot(n, ray));
    var r: vec3f = reflect(ray, n);
    var view: f32 = 1.0 - facing;
    var bend: f32 = dot(uv, vec3f(2.73, 6.12, 1.82));
    var braid: f32 = sin(4.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(13.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(29.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (0.276 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return metal;
}

// The low address bits select a common ancestor. Group its descendants
// around that bud. Their reach is bounded by the next two lengths plus
// the glow radius. This also contains the stem leading to the ancestor.
fn traceCrown(ro: vec3f, rd: vec3f, sky: vec3f, limit: f32, t: f32) -> vec4f {
    var col: vec3f = sky;
    var nearest: f32 = limit;
    var index: i32 = -1;
    var halo: vec3f = vec3f(0.0);
    for (var groupId: i32 = -1; groupId < 8; groupId++) {
        // The first group holds the trunk and its first two generations.
        if (groupId >= 0) {
            var joint: vec3f = textureLoad(branchTex, vec2i(3 * (7 + groupId) + 2, 0), 0).xyz;
            // 0.762 * (exp(-0.801) + exp(-1.068)) + sqrt(0.15) < 1.
            var miss: vec3f = cross(rd, joint - ro);
            if (dot(miss, miss) > 1.01) { continue; }
        }
        for (var j: i32 = 0; j < 7; j++) {
            var i: i32 = j;
            if (groupId >= 0) { i = 8 * (j + 1) - 1 + groupId; }
            var bud: vec4f = textureLoad(branchTex, vec2i(3 * i + 2, 0), 0);
            var toBud: vec3f = bud.xyz - ro;
            var depth: f32 = dot(rd, toBud);
            var offset: vec3f = toBud - rd * depth;
            var gap2: f32 = dot(offset, offset);
            var origin: vec4f = textureLoad(branchTex, vec2i(3 * i, 0), 0);
            var bound: f32 = max(0.40, 1.09 * origin.w);
            if (gap2 > bound * bound || depth < -bound || depth > limit + bound) { continue; }
            var dir: vec4f = textureLoad(branchTex, vec2i(3 * i + 1, 0), 0);
            var k: f32 = dir.w;
            var visible: f32 = clamp(11.0 * min(depth, limit - depth), 0.0, 1.0) * clamp(10.0 * bud.y + 0.6, 0.0, 1.0);
            visible *= 1.0 - smoothstep(0.048, 0.15, gap2);
            halo += pigment(0.063 + 0.061 * k) * (bud.w * visible / (1.0 + 2304.0 * gap2));
            var radius: f32 = 0.033 + 0.021 * treble + 0.023 * bud.w;
            var disc: f32 = radius * radius - gap2;
            if (disc > 0.0) {
                var d: f32 = depth - sqrt(disc);
                if (d > 0.0 && d < nearest) {
                    nearest = d;
                    index = 2 * i + 1;
                }
            }
            var delta: vec3f = origin.xyz - ro;
            var perpendicular: vec3f = cross(rd, delta);
            if (dot(perpendicular, perpendicular) > 0.337 * origin.w * origin.w) { continue; }
            var a: vec3f = dir.xyz;
            var d: f32 = twigHit(delta, rd, a, origin.w, k, nearest);
            if (d < nearest) {
                nearest = d;
                index = 2 * i;
            }
        }
    }
    if (index >= 0) { col = finishCrown(ro + nearest * rd, rd, index, t); }
    return vec4f(col + halo * (1.07 + treble) * (1.51 + glow), nearest);
}



@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.0, 0.956, -3.91);
    var rd: vec3f = normalize(vec3f(p.x, p.y - 0.207, 2.19));
    if (rigChanged()) {
        ro = rigOrigin(ro, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.91);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var sky: vec3f = drift(rd, t, 0.153) * 0.51;
    var plane: f32 = min(99.0, ro.y / max(0.0001, -rd.y));
    var wave: vec2f = ro.xz + plane * rd.xz;
    var front: vec4f = vec4f(sky, plane);
    // Bound the near shore by all fork lengths plus the glow radius.
    if (plane == 99.0 || wave.y > -2.81) {
        front = traceCrown(ro, rd, sky, plane, t);
    }
    var col: vec3f = front.rgb;
    if (plane < 99.0 && front.w >= plane && wave.y < 1.82) {
        var r: f32 = length(wave);
        var chop: f32 = sin(wave.x * 8.31 + wave.y * 17.0 - t) * cos(wave.y * 13.71 + t);
        var swell: f32 = sin(11.7 * r - 3.0 * t + 0.56 * chop);
        var ripple: f32 = 0.47 * chop + swell;
        var attenuation: f32 = 0.33 + 0.21 * chop + 0.19 * bell(r);
        // A reflection begins at the surface, so a branch in front stays intact.
        var mirror: vec3f = vec3f(wave.x, 0.0, wave.y);
        var bounce: vec3f = normalize(vec3f(rd.x + 0.028 * chop, -rd.y + 0.061 * ripple, rd.z));
        var reflected: vec4f = traceCrown(mirror, bounce, sky, 99.0, t);
        var light: f32 = crest(cos(24.0 * r + 0.81 * chop - 6.0 * t));
        var water: vec3f = pigment(0.296) * (0.069 + 0.09 * swell + 0.057 * chop);
        water += pigment(0.131) * (0.47 + treble) * light * bell(1.38 * r);
        water += pigment(0.073) * (0.021 + 0.13 * crest(chop)) * bell(2.1 * wave.x);
        var shore: f32 = 1.0 - smoothstep(-0.12, 1.82, wave.y);
        // The direct ray missed the wood. Its glow lies in front of the water.
        col = mix(sky, mix(water, reflected.rgb, attenuation), shore) + (front.rgb - sky);
        col += pigment(0.156) * 0.24 * bell(14.0 * (p.y + 0.317)) * shore;
    }
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
