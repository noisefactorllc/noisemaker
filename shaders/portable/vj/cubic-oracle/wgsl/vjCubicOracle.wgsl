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

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

// Return the conservative step and the surface coordinate used by the moving inlay.
fn field(point: vec3f, t: f32) -> vec2f {
    var q: vec3f = vec3f(rot(point.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), point.z);
    q = vec3f(q.x, rot(q.yz, 2.0 * t + 0.48));
    q = vec3f(rot(q.xz, 0.61 * sin(3.0 * t)), q.y);
    var a: vec3f = abs(q);
    var d: f32 = max(max(a.x, a.y), a.z) - 0.665;
    var s: f32 = 1.0;
    for (var j: i32 = 0; j < 2; j++) {
        var v: vec3f = abs(fract(q * (s / 1.33) + vec3f(0.5)) - vec3f(0.5));
        var crossCut: f32 = min(max(v.x, v.y), min(max(v.y, v.z), max(v.z, v.x)));
        var aperture: f32 = 0.203 + 0.059 * bass + 0.088 * sin(4.0 * t + 2.36 * f32(j));
        d = max(d, (aperture - crossCut) * 1.33 / s);
        s *= 3.0;
    }
    d -= 0.016;
    var stripe: f32 = a.x + a.y + a.z - max(max(a.x, a.y), a.z);
    return vec2f(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

// Fractures in the obsidian pavement catch glancing light from above.
fn tessellate(sky: vec3f, uv: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    var z: f32 = 1.0 / (max(-uv.y, 0.0) + 0.17);
    var p: vec2f = vec2f(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    var id: vec2f = floor(p);
    var v: f32 = seedAt(id);
    var gap: vec2f = fract(p) - vec2f(0.5);
    var cut: f32 = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    var d: f32 = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    var aa: f32 = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    var groove: f32 = bell(d / aa) * min(1.0, 0.037 / aa);
    var spec: f32 = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    var wave: f32 = ridge(cos(3.56 * length(p) - 5.0 * t));
    var shine: f32 = 0.04 + 0.47 * spec + 0.37 * wave;
    var glass: vec3f = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3f(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    var drift: vec2f = vec2f(0.34 * sin(2.0 * t), 0.04 * cos(3.0 * t));
    p -= drift;
    var lens: f32 = 2.42 + 0.25 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    var reach: f32 = 1.47;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var travel: f32 = aim - sqrt(max(0.0, entry));
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    var closest: f32 = 1.0;
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > 5.5) { break; }
        travel += hit.x * 0.74;
    }
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Perspective light boxes sweep past the aperture.
    var room: vec2f = rot(p + drift * 0.58, 0.25 * sin(3.0 * t) + 0.2 * mid);
    var walls: vec2f = abs(room) * vec2f(0.72, 1.0);
    var edge: f32 = max(walls.x, walls.y);
    var lane: f32 = min(walls.x, walls.y) / max(edge, 0.1);
    var frame: f32 = cell(3.2 * log(0.38 + edge) - 3.0 * t / TAU);
    var pulse: f32 = bell(10.0 * frame) + 0.48 * bell(23.0 * (frame - 0.139));
    var rails: f32 = bell(13.0 * cell(lane * 4.0)) * smoothstep(0.18, 0.6, edge);
    col = pigment(0.43) * (0.087 + 0.48 * pulse + 0.27 * rails);
    col += pigment(0.23) * (0.09 + 0.86 * glow) * (pulse * rails + bell(2.8 * edge));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A tilted city block rotates inside a sunlit freight bay.
    var yard: vec2f = vista + vec2f(0.18 * sin(t), 0.357);
    var smog: f32 = sin(28.0 * yard.y + 1.54 * sin(4.68 * yard.x + t));
    var sun: f32 = length(yard - vec2f(-0.81 + 0.21 * sin(t), 0.689));
    var factory: vec3f = pigment(-0.171) * (0.39 + 0.14 * smog + 1.78 * bell(2.4 * sun));
    factory += vec3f(1.61, 0.86, 0.31) * (1.0 - smoothstep(0.187, 0.193, sun));
    factory = district(factory, yard, t, -0.196, 14.0, 1.04);
    factory = tessellate(factory, vista + vec2f(0.0, 0.407), t, -0.079, drift.x);
    col = 0.18 * col + factory;
    var cubeShadow: f32 = length(vec2f(vista.x - drift.x, 4.87 * (vista.y + 0.842)));
    col *= 1.0 - 0.81 * bell(1.41 * cubeShadow);
    col += pigment(-0.194) * (0.13 + 0.41 * ridge(cos(3.0 * t))) * bell(16.7 * (cubeShadow - 0.64));
    var haze: vec3f = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.x - v.z + v.y;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(2.13 * hit.y - 3.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.097 * s + 0.072 * sin(3.0 * t) + 0.16 * abs(n.y);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
        col += vec3f(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        var fresnel: f32 = 0.05 + 0.95 * rim * rim * rim * rim;
        var horizonLight: f32 = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        var aperture: f32 = 0.026 + 3.7 * pixel;
        var dispersion: vec3f = (vec3f(horizonLight) + vec3f(-0.022, 0.0, 0.031) * rim) / aperture;
        var skylight: vec3f = vec3f(1.0) / (vec3f(1.0) + dispersion * dispersion);
        var stripFlash: f32 = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.460 + 0.22 * diffuse;
        col += 0.930 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var tile: f32 = cell(5.0 * hit.y);
        var scan: f32 = bell(22.0 * tile) * (0.31 + 1.41 * ridge(cos(9.0 * pos.z + 6.0 * t)));
        col += pigment(0.31) * scan * (0.84 + treble);
        col *= 0.38 + 0.62 * smoothstep(0.49, 0.86, radius);
        // Angle-cut tiled cladding has inset luminous sockets.
        var panel: vec3f = vec3f(rot(pos.xy, 0.41 * sin(4.0 * t) + 0.6 * mid + 0.19), pos.z);
        panel = vec3f(panel.x, rot(panel.yz, 2.0 * t + 0.48));
        panel = vec3f(rot(panel.xz, 0.61 * sin(3.0 * t)), panel.y);
        var grid: vec3f = abs(fract(panel * 6.767 + vec3f(0.5)) - vec3f(0.5));
        var bevel: f32 = max(grid.x, max(grid.y, grid.z));
        var tracery: f32 = bell((bevel - 0.411) / (0.034 + 7.0 * pixel));
        var port: f32 = bell((length(grid) - 0.246) / (0.035 + 7.0 * pixel));
        var blink: f32 = ridge(cos(23.0 * hit.y - 7.0 * t));
        col *= 1.0 - 0.61 * tracery;
        col += pigment(0.621) * (0.15 + 2.6 * blink) * (0.43 * tracery + port);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.47 * blink;
        col += pigment(-0.178) * (0.84 * tracery + 0.56 * port) * (0.58 + diffuse);
        col = mix(haze, col * 0.72, coverage);
    }

    var buttress: vec2f = abs(vista + vec2f(0.141 * cos(t), 0.0));
    var girder: f32 = abs(buttress.x + 0.27 * vista.y - 1.571) - 0.074;
    var strut: f32 = max(girder, abs(fract(4.2 * vista.y) - 0.5) - 0.47);
    var rivet: f32 = bell(115.0 * length(vec2f(girder + 0.031, 0.237 * (fract(4.2 * vista.y) - 0.5))));
    var guide: f32 = bell(174.0 * (girder + 0.017));
    var iron: vec3f = pigment(-0.133) * (0.026 + 0.43 * bell(112.0 * strut));
    iron += pigment(-0.141) * ((0.51 + 1.43 * ridge(cos(12.0 * vista.y + t * 3.0))) * rivet + 0.28 * guide);
    col = mix(col, iron, 1.0 - smoothstep(-0.003, 0.004, strut));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
