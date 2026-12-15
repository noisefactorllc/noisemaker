@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var pathTex: texture_2d<f32>;

const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
}

// A broken skyline, recessed floors and scattered windows.
fn district(sky: vec3f, view: vec2f, t: f32, tint: f32, columns: f32, size: f32) -> vec3f {
    var scene: vec3f = sky;
    for (var k: i32 = 0; k < 3; k++) {
        var depth: f32 = f32(k);
        var x: f32 = (view.x + (0.055 + 0.06 * depth) * sin(t)) * columns / (1.0 + depth) + depth * 17.2;
        var id: f32 = floor(x);
        var r: f32 = seedAt(vec2f(id, depth + 37.0));
        var q: f32 = seedAt(vec2f(id, depth + 65.0));
        var h: f32 = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs(view.x)));
        var y: f32 = view.y + 0.135 * depth + 0.028 * q;
        var u: f32 = fract(x) - 0.5;
        var edge: f32 = max(y - h + 0.058 * step(0.17, abs(u)), (abs(u) - 0.33 - 0.11 * q) * (1.0 + depth) / columns);
        var tower: f32 = max(y - h - 0.129 * q, abs(u + 0.138) * (1.0 + depth) / columns - 0.007);
        var shape: f32 = min(edge, tower);
        var cells: vec2f = vec2f(x * 5.0, y * (33.0 - 6.0 * depth));
        var slot: vec2f = abs(fract(cells) - vec2f(0.5));
        var windows: f32 = smoothstep(0.58, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.217, 0.41, max(slot.x, slot.y)));
        var sideLit: f32 = smoothstep(0.08, 0.113, u);
        var stone: vec3f = pigment(tint - 0.11) * (0.067 + 0.26 * sideLit * q) * (1.0 - 0.37 * depth);
        stone += pigment(tint + 0.089) * (0.41 + 0.71 * r) * windows;
        var beacon: f32 = bell(73.0 * length(vec2f((u + 0.138) / columns, y - h - 0.129 * q)));
        scene = mix(scene, stone + sky * (0.34 - 0.143 * depth), 1.0 - smoothstep(-0.002, 0.003, shape));
        scene += pigment(tint + 0.12) * (0.16 * bell(144.0 * shape) * q + 1.76 * beacon * ridge(cos(2.0 * t + id)));
    }
    return scene;
}

// Parallax separates long glowing splinters from the soft lights behind.
fn fragments(view: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = vec3f(0.0);
    for (var j: i32 = 0; j < 2; j++) {
        var depth: f32 = f32(j);
        var v: vec2f = view * (5.42 - 2.02 * depth) + vec2f(0.47 * sin(t + depth), (2.0 + depth) * t / TAU);
        var id: vec2f = floor(v);
        id.y = floor(0.01 + fract(id.y / (2.0 + depth)) * (2.0 + depth));
        var r: f32 = seedAt(id);
        var q: f32 = seedAt(id - vec2f(3.0, 23.0));
        var delta: vec2f = fract(v) - vec2f(0.22 + 0.56 * q, 0.37 + 0.25 * r);
        var shard: vec2f = rot(delta, 0.41 * sin(5.3 * q + 2.0 * t));
        var d: f32 = abs(shard.x) + 0.27 * abs(shard.y);
        var pulse: f32 = ridge(cos(3.0 * t + 6.28 * r));
        var flare: f32 = bell(32.0 * d) * (1.0 - smoothstep(0.025, 0.096, d));
        var core: f32 = 1.0 - smoothstep(0.019, 0.032, d);
        result += (pigment(tint + 0.19 * r) + vec3f(0.35)) * (core + 0.51 * flare) * (0.32 + 2.48 * pulse) * q * q;
    }
    return result;
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;
    windowUV.x = windowUV.x * -1.31;

    // Violet ink and the tapering splash of a moving nib.
    p = rot(p - vec2f(0.113 * cos(t), 0.038 * sin(4.0 * t)), 0.094 * sin(2.0 * t));
    var tip: vec2f = textureLoad(pathTex, vec2i(102, 0), 0).xy;
    var grainPos: vec2f = rot(p + 0.072 * tip, 0.37);
    var pool: f32 = grainPos.y + 0.148 * sin(4.6 * grainPos.x + 2.0 * t) + 0.071 * cos(7.1 * grainPos.x - 3.0 * t);
    var marbling: f32 = cos(18.0 * pool + 2.0 * sin(5.41 * pool + 2.0 * t));
    var varnish: f32 = ridge(cos(1.81 * grainPos.x + 3.0 * t));
    col = pigment(-0.133 + 0.082 * pool) * (0.073 + 0.26 * bell(1.31 * pool));
    col += pigment(0.1) * (0.053 + 0.35 * varnish) * bell(2.1 * marbling);
    col += pigment(0.295) * 1.71 * bell(8.0 * length(p - tip));
    for (var j: i32 = 1; j < 7; j++) {
        var age: f32 = f32(j) / 7.0;
        var drop: vec2f = textureLoad(pathTex, vec2i(102 + j, 0), 0).xy;
        col += pigment(0.31) * (1.0 - age) * bell(length(p - drop) * (33.0 + 33.0 * age));
    }
    // The traveling nib illuminates the nearest rooftops.
    var city: vec2f = vista + vec2f(0.11 * sin(t), 0.61);
    var halo: f32 = length(p - tip);
    var trace: f32 = bell(34.0 * (p.x - tip.x)) * bell(3.48 * halo);
    var spray: f32 = vaporAt(city * vec2f(1.62, 4.63) + vec2f(cos(t), 0.71 * sin(t)));
    var inkSky: vec3f = pigment(-0.12 + 0.29 * spray) * (0.42 + 0.67 * spray) * bell(city.y);
    inkSky += pigment(0.25) * (1.27 * trace + 0.52 * bell(2.81 * halo));
    col = district(inkSky, city, t, 0.32, 18.0, 0.73) + col * 0.81;

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    var aura: f32 = 0.0;
    var nearest: f32 = 1000.0;
    var radial: f32 = 10.0;
    var span: f32 = 1.0;
    var z: f32 = 0.0;
    var flow: f32 = 0.0;
    var local: vec2f = vec2f(0.0);
    var tangent: vec2f = vec2f(1.0, 0.0);
    var prev: vec3f = textureLoad(pathTex, vec2i(0, 0), 0).xyz;
    for (var i: i32 = 1; i <= 101; i++) {
        var u: f32 = f32(i) / 101.0;
        var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
        var axis: vec2f = next.xy - prev.xy;
        // Skip spans outside the support of the widest halo.
        var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
        if (max(gapToBox.x, gapToBox.y) < 0.313) {
            var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
            var samplePos: vec3f = mix(prev, next, along);
            var offset: vec2f = p - samplePos.xy;
            var d: f32 = length(offset);
            var f: f32 = (f32(i - 1) + along) / 101.0;
            var width: f32 = 1.19 * (0.072 + 0.017 * bass) * (1.0 + 0.39 * samplePos.z) * (0.136 + 0.86 * pulse(TAU * f - t));
            var gap: f32 = d - width;
            var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
            aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
            var score: f32 = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
            // Make a shared endpoint choose the same tangent on both backends.
            if (score + 0.000001 < nearest) {
                nearest = score;
                radial = d / width;
                span = width;
                z = samplePos.z;
                flow = f;
                local = offset / width;
                tangent = axis;
            }
        }
        prev = next;
    }
    var pixel: f32 = 2.0 / (resolution.y * zoom);
    var aa: f32 = max(0.018, 0.68 * pixel / span);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
    var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
    var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
    var specular: f32 = ridge(min(1.0, key));
    var pulseLight: f32 = ridge(cos(TAU * flow - t));
    var tint: f32 = 0.147 * sin(TAU * flow + 3.0 * t) + 0.19 * z - 0.031;
    var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
    var grain: f32 = bell(17.0 * (local.y + 0.25 * local.x + 0.36));
    var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
    var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
    tube += pigment(tint + 0.18) * (0.47 + 1.4 * treble) * pulseLight;
    tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
    tube += pigment(0.313) * grain * (0.34 + 1.61 * pulseLight);
    tube += vec3f(2.07 * ridge(pulseLight) * front);
    var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
    var polish: f32 = max(0.058, 0.74 * pixel / span);
    var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
    var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
    tube *= 0.33 + 0.36 * front + 0.16 * specular;
    tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
    tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
    var quill: f32 = cos(8.0 * bank + 1.27 * sin(TAU * flow * 6.0 - 2.0 * t));
    var filament: f32 = bell(quill / (0.18 + polish));
    tube += pigment(0.47) * filament * (0.31 + 1.13 * pulseLight);
    tube += vec3f(0.58 * filament * ribbon);
    tube *= 0.31 + 0.41 * filament + 0.38 * pulseLight;
    tube += pigment(0.17) * grain * (0.4 + pulseLight);
    col = mix(col, weight * tube, cover);
    col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
    col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));

    var bridge: vec2f = vista + vec2f(0.57 * sin(t), 0.91);
    var wire: f32 = bridge.y - 0.076 * cos(4.62 * bridge.x);
    var cable: f32 = bell(124.0 * wire) + 0.51 * bell(127.0 * (wire + 0.046));
    col += pigment(0.294) * cable * (0.33 + 1.31 * bell(2.34 * (vista.x - tip.x)));
    col += fragments(rot(2.26 * (p - tip), 0.3), t, 0.13) * 1.79 * bell(2.1 * halo);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var flowUV: vec2f = windowUV + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
