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

// A local orthonormal frame gives the same ray parameter for every shell.
// Intersect the scaled sphere and transform its normal by the inverse radii.
fn jewel(under: vec4f, origin: vec3f, ray: vec3f, centre: vec3f, axis: vec3f, across: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    var w: vec3f = cross(axis, across);
    var p: vec3f = origin - centre;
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
    var braid: f32 = sin(4.0 * uv.x + 2.76 * sin(bend + t)) + 0.53 * cos(13.0 * uv.y - t);
    var groove: f32 = bell(9.2 * braid);
    var lint: f32 = crest(cos(29.0 * uv.x + 4.2 * braid + 11.0 * uv.z));
    var diffuse: f32 = 0.53 + 0.43 * dot(n, normalize(vec3f(-0.48, 0.83, -0.41)));
    var lamp: f32 = crest(1.0 - abs(r.y + 0.27 * sin(5.0 * r.x + t) - 0.2));
    var sparks: f32 = crest(1.0 - abs(0.61 * r.x + 0.82 * r.z + 0.37)) * crest(abs(r.y));
    var metal: vec3f = pigment(tint + 0.092 * braid + 0.241 * view) * (0.181 + 0.27 * lint + 0.52 * diffuse);
    metal += pigment(tint + 0.29) * (0.32 * view + (0.48 + treble) * groove + 0.87 * lamp);
    metal += vec3f(0.91, 0.88, 1.0) * (0.276 * lamp * lamp + 2.4 * sparks + 0.57 * crest(view));
    return vec4f(metal, depth);
}

fn bead(under: vec4f, o: vec3f, d: vec3f, centre: vec3f, radii: vec3f, tint: f32, t: f32) -> vec4f {
    return jewel(under, o, d, centre, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), radii, tint, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var ro: vec3f = vec3f(0.0, 1.26, -3.91);
    var rd: vec3f = normalize(vec3f(p.x, p.y - 0.17, 2.27));
    var col: vec3f = drift(rd, t, 0.153) * 0.51;
    var attenuation: f32 = 1.0;
    if (rd.y < -ro.y * rd.z / 3.91) {
        var z: f32 = -ro.y / rd.y;
        var wave: vec2f = ro.xz + z * rd.xz;
        var ripple: f32 = sin(wave.x * 4.51 + wave.y * 17.0 - t) * cos(wave.y * 13.71 + t);
        attenuation = 0.51 + 0.21 * ripple;
        ro = vec3f(ro.x, -ro.y, ro.z);
        rd = normalize(vec3f(rd.x + 0.04 * ripple, -rd.y + 0.02 * ripple, rd.z));
    }
    var hit: vec4f = vec4f(col, 99.0);
    var halo: vec3f = vec3f(0.0);
    for (var i: i32 = 0; i < 63; i++) {
        var bud: vec4f = textureLoad(branchTex, vec2i(3 * i + 2, 0), 0);
        var offset: vec3f = cross(rd, bud.xyz - ro);
        var gap2: f32 = dot(offset, offset);
        var origin: vec4f = textureLoad(branchTex, vec2i(3 * i, 0), 0);
        var dir: vec4f = textureLoad(branchTex, vec2i(3 * i + 1, 0), 0);
        var k: f32 = dir.w;
        halo += pigment(0.063 + 0.061 * k) * bud.w * (1.07 + treble) / (1.0 + 2304.0 * gap2);
        // A sphere about the bud contains the entire tapered branch.
        var size: f32 = origin.w;
        if (gap2 > 1.18 * size * size) { continue; }
        var centre: vec3f = origin.xyz;
        var a: vec3f = dir.xyz;
        var refAxis: vec3f = vec3f(0.0, 0.0, 1.0);
        if (abs(a.z) > 0.9999) { refAxis = vec3f(1.0, 0.0, 0.0); }
        var across: vec3f = normalize(cross(a, refAxis));
        var r: f32 = 0.094 * size;
        hit = jewel(hit, ro, rd, centre, a, across, vec3f(0.58 * size, r, r), 0.058 + 0.051 * k, t);
        hit = bead(hit, ro, rd, bud.xyz, vec3f(0.029 + 0.014 * treble), 0.857, t);
    }
    var ripples: vec3f = pigment(0.39) * (0.37 + 0.25 * sin(110.0 * p.y + 2.74 * sin(5.0 * p.x + t) + t));
    var floorY: f32 = p.y + 0.56;
    var shiver: f32 = sin(13.7 * p.x + 2.89 * cos(14.6 * floorY + t));
    var rings: f32 = length(vec2f(p.x * 0.661, floorY * 3.89));
    var rootLight: f32 = bell(3.0 * rings) * crest(cos(28.0 * rings + shiver - 3.0 * t));
    ripples += pigment(0.131) * (0.47 + treble) * rootLight;
    col = mix(ripples, hit.rgb, attenuation) + halo * attenuation + pigment(0.156) * 0.39 * bell(9.0 * rd.y);
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
