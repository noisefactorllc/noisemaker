@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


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
    var q: vec3f = vec3f(rot(point.xy, 0.108 * sin(3.0 * t) + 0.11 * cos(2.0 * t)), point.z);
    q = vec3f(rot(q.xz, 0.41 * sin(2.0 * t)), q.y);
    var arch: f32 = 0.21 * sin(2.6 * q.x + 3.0 * t + 0.63 * sin(t - 2.71 * q.x));
    var spine: vec2f = q.yz - vec2f(0.092 * cos(3.0 * t + 2.63 * q.x - 1.16 * sin(t + q.x)), arch);
    var along: f32 = clamp(q.x, -1.19, 1.19);
    var turn: f32 = along * (4.0 + 0.73 * sin(3.0 * t)) + 4.0 * t + 0.24f * 1.71;
    var s: vec2f = rot(spine, turn);
    var mouth: f32 = 0.318 + 0.084 * 0.18f + 0.097 * sin(3.2 * along - 5.0 * t);
    var tube: f32 = length(vec3f(abs(s.x) - mouth, s.y, q.x - along)) - 0.079;
    var beat: f32 = ridge(cos(5.0 * q.x - 6.0 * t));
    var core: f32 = length(vec3f(cell(q.x * 3.4) / 3.4, spine)) - 0.084 - 0.039 * beat;
    var d: f32 = min(tube * 0.416, max(abs(q.x) - 1.32, core * 0.67));
    var stripe: f32 = q.x + 0.51 * s.y + 0.23 * sign(s.x) * smoothstep(0.14, 0.24, length(s));
    return vec2f(d, stripe);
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

// Project a series of ridges through moving haze. Near spires cross the distant light.
fn basin(uv: vec2f, t: f32, tint: f32, horizon: f32, spires: f32) -> vec3f {
    var path: f32 = 0.67 * sin(t + 7.02) + 0.14 * cos(2.0 * t);
    var sky: vec2f = vec2f(uv.x + 0.14 * path, uv.y - horizon);
    var airUV: vec2f = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2f(0.14 * path, -horizon); }
    var lamp: vec2f = airUV - vec2f(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    var ray: f32 = length(lamp);
    var wisps: f32 = vaporAt(airUV * vec2f(1.81, 8.14) + vec2f(0.32 * cos(t - 1.27 * airUV.y), 0.24 * sin(2.0 * t + 1.93 * airUV.x)));
    var sun: f32 = 1.0 - smoothstep(0.146, 0.155, ray);
    var glowColor: vec3f = pigment(tint + 0.33) + vec3f(0.23, 0.12, 0.09);
    var air: vec3f = pigment(tint) * (0.028 + 0.52 * bell(2.76 * airUV.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(airUV, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, airUV.y);
    if (sky.y > 0.84) { return air; }
    // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
    var best: f32 = 1.0;
    var travel: f32 = 4.0;
    var prev: f32 = 0.24;
    var lastZ: f32 = 0.29;
    var offset: vec2f = vec2f(0.69 * path, 0.17 * sin(t));
    var terrainHeight: f32 = 0.0;
    var slopeRay: vec3f = vec3f(uv.x, sky.y + 0.24, 1.0);
    if (rigChanged()) {
        var groundEye: vec3f = rigOrigin(vec3f(offset.x, 0.0, offset.y), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        slopeRay = rigDirection(vec3f(slopeRay.xy * rigFov(), slopeRay.z), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        offset = groundEye.xz;
        terrainHeight = groundEye.y;
    }
    for (var k: i32 = 0; k < 14; k++) {
        var depth: f32 = 0.41 + 0.083 * f32(k) + 0.0151 * f32(k * k);
        var footprint: vec2f = vec2f(uv.x * depth, depth) + offset;
        if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
        var baseRock: f32 = densityAt(footprint * vec2f(2.21, 1.44));
        var rough: f32 = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
        var reliefY: f32 = (0.69 + spires * 0.36) * baseRock + 0.129 * rough - 0.531;
        var gap: f32 = (sky.y + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
        if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
        if (gap < best) {
            best = gap;
            travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
        }
        if (gap < -0.005) { break; }
        lastZ = depth;
        prev = gap;
    }
    if (best < 0.03) {
        var hit: vec2f = vec2f(uv.x * travel,travel) + offset;
        if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
        var mapUV: vec2f = hit * vec2f(2.21, 1.44);
        var base: f32 = densityAt(mapUV);
        var slopeX: f32 = densityAt(mapUV + vec2f(0.047,0.0)) - base;
        var slopeZ: f32 = densityAt(mapUV + vec2f(0.0,0.054)) - base;
        var normal: vec3f = normalize(vec3f(-slopeX,0.02,-0.69 * slopeZ));
        var lit: f32 = max(0.0,dot(normal,vec3f(0.75,0.33,0.57)));
        var strata: f32 = densityAt(hit * 11.2 + vec2f(travel * 6.0,sky.y * travel * 39.0));
        var fade: f32 = smoothstep(0.47,4.9,travel);
        var rock: vec3f = pigment(tint + 0.073) * (0.059 + 0.14 * strata + 0.26 * fade);
        rock += glowColor * (0.13 + 0.93 * bell(2.3 * ray)) * lit * (strata * 0.65 + 0.19);
        rock += glowColor * 0.35 * bell(91.0 * best) * strata;
        air = mix(air,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
    }
    return air;
}

// Foreshorten the windings about the horizon and resolve them against the axle.
fn terminal(sky: vec3f, uv: vec2f, t: f32) -> vec3f {
    var x: f32 = abs(uv.x);
    var aa: f32 = 1.48 / (resolution.y * zoom);
    var foot: f32 = length(vec2f(x, 3.9 * (uv.y + 0.062)));
    var pulse: f32 = ridge(cos(6.0 * t));
    var head: f32 = length(vec2f(x, uv.y - 1.212));
    var brass: vec3f = pigment(0.46) + vec3f(0.063);
    var plasma: vec3f = pigment(-0.111) + vec3f(0.058);
    var col: vec3f = sky * (1.0 - 0.91 * bell(4.7 * foot));
    col += plasma * (0.15 + 0.41 * pulse) * bell(5.84 * head);
    if (x > 0.31 || uv.y < -0.26 || uv.y > 1.46) { return col; }

    // Rubbed metal against the pavement. Carry the rim into its reflection.
    var baseZ: f32 = sqrt(max(0.0, 0.207 * 0.207 - x * x));
    var baseY: f32 = uv.y + 0.062 + 0.256 * baseZ;
    var polish: f32 = bell(29.0 * (uv.x - 0.35 * baseZ));
    var ground: f32 = 1.0 - smoothstep(0.207 - aa, 0.207 + aa, foot);
    col = mix(col, brass * (0.08 + 0.42 * polish), ground);
    col += plasma * bell(49.0 * (baseY + 0.033)) * smoothstep(-0.26, -0.15, uv.y) * (0.14 + polish) * (1.0 - smoothstep(0.17, 0.22, x));
    var h: f32 = uv.y + (0.58 - uv.y) * 0.42 * baseZ;
    var heel: f32 = 1.0 - smoothstep(0.027, 0.19, h);
    var cap: f32 = smoothstep(1.01, 1.105, h) * (1.0 - smoothstep(1.107, 1.17, h));
    var radius: f32 = 0.049 + 0.158 * heel + 0.072 * cap;
    var z: f32 = sqrt(max(0.0, radius * radius - x * x));
    var angle: f32 = atan2(uv.x, z + 0.0001);
    var lathe: f32 = h + (h - 0.58) * 0.42 * (baseZ - z);
    var ridgeY: f32 = abs(cell(19.0 * lathe));
    var flute: f32 = bell(19.0 * sin(8.0 * angle + 4.0 * lathe));
    var highlight: f32 = bell(8.6 * (angle - 0.45 + 0.21 * sin(2.0 * t)));
    var metal: vec3f = brass * (0.056 + 1.27 * highlight + 0.38 * flute + 0.21 * bell(9.0 * ridgeY));
    metal += plasma * (0.053 + 0.79 * pulse) * bell(5.7 * (angle - 1.26));
    metal += vec3f(0.89) * bell(19.0 * (angle + 0.53)) * (0.21 + heel + cap);
    metal += plasma * (0.37 + 1.93 * polish) * bell(179.0 * (baseY - 0.019));
    var d: f32 = max(max(-baseY, h - 1.21), x - radius);
    col = mix(col, metal, 1.0 - smoothstep(-aa, aa, d));

    // Keep the rear arc behind the shaft. A current travels up the helix.
    if (uv.y > 0.13 && uv.y < 1.1) {
        var turn: f32 = clamp(floor((uv.y - 0.149) / 0.148), 0.0, 5.0);
        var yc: f32 = 0.223 + turn * 0.148;
        var charge: f32 = ridge(cos(turn * 1.14 - 5.0 * t));
        var r: f32 = 0.135 + 0.026 * cos(turn * 1.14 - 5.0 * t) + 0.031 * 0.18f;
        var side: f32 = sqrt(max(0.0, r * r - x * x));
        var slope: f32 = (yc - 0.58) * 0.49;
        var delta: f32 = uv.y - yc - 0.077 * uv.x * sin(3.0 * t + turn);
        var front: f32 = delta - slope * side;
        var rear: f32 = delta + slope * side;
        var wire: f32 = length(vec2f(max(x - r, 0.0), front));
        var back: f32 = length(vec2f(max(x - r, 0.0), rear));
        var roll: f32 = sqrt(max(0.0, 1.0 - wire * wire / 0.000361));
        var a: f32 = atan2(uv.x, side + 0.0001);
        var chase: f32 = ridge(cos(4.0 * a - turn + 6.0 * t));
        var enamel: vec3f = plasma * (0.049 + 0.31 * roll + 1.19 * chase * roll + 0.32 * charge);
        enamel += (brass + vec3f(0.42)) * (0.28 + 1.91 * chase) * bell(284.0 * (front - 0.009 * roll));
        enamel += vec3f(0.58) * bell(12.0 * (a + 0.51)) * roll;
        var exposed: f32 = smoothstep(0.049 - aa, 0.049 + aa, x);
        col = mix(col, plasma * (0.13 + 0.5 * charge), exposed * (1.0 - smoothstep(0.015 - aa, 0.015 + aa, back)));
        col = mix(col, enamel, 1.0 - smoothstep(0.019 - aa, 0.019 + aa, wire));
        col += plasma * (0.11 + 0.65 * charge) * bell(59.0 * wire) * (1.0 - smoothstep(0.052, 0.074, abs(uv.y - yc)));
    }
    var crownZ: f32 = sqrt(max(0.0, 0.081 * 0.081 - head * head));
    var n: vec3f = vec3f(uv.x, uv.y - 1.212, crownZ) / 0.081;
    var key: f32 = ridge(dot(n, vec3f(0.36, 0.62, 0.69)));
    var sphere: vec3f = brass * (0.14 + 0.75 * n.z) + plasma * (0.42 + 1.6 * pulse) * (1.0 - n.z);
    sphere += vec3f(2.2 * key + 0.56 * bell(9.4 * (n.y + 0.29))) * n.z;
    col = mix(col, sphere, 1.0 - smoothstep(0.081 - aa, 0.081 + aa, head));
    return col + plasma * (0.21 + pulse) * bell(87.0 * (head - 0.087)) * (1.0 - smoothstep(0.12, 0.22, head));
}

// Fractures in the obsidian pavement catch glancing light from above.
fn tessellate(sky: vec3f, uv: vec2f, t: f32, tint: f32, lamp: f32) -> vec3f {
    if (uv.y >= 0.0) { return sky; }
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
    windowUV.x = windowUV.x * 1.07;

    var drift: vec2f = vec2f(0.153 * cos(t), 0.084 * sin(2.0 * t));
    p -= drift;
    var lens: f32 = 3.11 + 0.144 * sin(4.0 * t);
    var ray: vec3f = normalize(vec3f(p, -lens));
    var origin: vec3f = vec3f(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3f(ray.xy * rigFov(), ray.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
    }
    // Clip against the coil envelope in its rotated cross-section.
    var tilt: f32 = 0.108 * sin(3.0 * t) + 0.11 * cos(2.0 * t);
    var swivel: f32 = 0.41 * sin(2.0 * t);
    var slope: vec2f = rot(ray.xy, tilt);
    var axisRay: vec2f = vec2f(rot(vec2f(slope.x, ray.z), swivel).y, slope.y);
    var axisStart: vec2f = vec2f(origin.z * cos(swivel), 0.0);
    if (rigChanged()) {
        var axisOffset: vec2f = rot(origin.xy, tilt);
        axisStart = vec2f(rot(vec2f(axisOffset.x, origin.z), swivel).y, axisOffset.y);
    }
    var projected: f32 = -dot(axisStart, axisRay);
    var raySquare: f32 = max(0.000001, dot(axisRay, axisRay));
    var cylinder: f32 = projected * projected - raySquare * (dot(axisStart, axisStart) - 0.81 * 0.81);
    var halfSpan: f32 = sqrt(max(0.0, cylinder));
    var reach: f32 = 1.56;
    var aim: f32 = -dot(origin, ray);
    var entry: f32 = reach * reach - dot(origin, origin) + aim * aim;
    var globe: f32 = sqrt(max(0.0, entry));
    var travel: f32 = max(aim - globe, (projected - halfSpan) / raySquare);
    if (rigChanged()) { travel = max(0.001, travel); }
    var farSide: f32 = min(aim + globe, (projected + halfSpan) / raySquare);
    var envelope: f32 = smoothstep(0.0, 0.094, cylinder) * smoothstep(0.0, 0.17, farSide - travel);
    var cone: f32 = 1.0 / (lens * zoom * resolution.y);
    if (rigChanged()) {
        cone *= rigFov();
    }
    var closest: f32 = 1.0;
    var gapPixels: f32 = 1.55;
    var surfaceTravel: f32 = travel;
    var surfaceHit: vec2f = vec2f(1.0);
    var pos: vec3f = origin;
    var hit: vec2f = vec2f(1.0);
    for (var i: i32 = 0; i < 66; i++) {
        if (entry < 0.0 || cylinder < 0.0 || travel > farSide) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        var separation: f32 = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel)) { break; }
        travel += hit.x * 0.92;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    var pixel: f32 = max(0.0005, cone * travel);
    var radius: f32 = length(pos);
    var coverage: f32 = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // Wide standing waves meet an electrical discharge behind the coils.
    // The opaque part of a hit replaces the environment completely.
    if (coverage < 1.0) {
        var wall: vec2f = p + 0.7 * drift;
        var arc: f32 = wall.y - 0.15 * sin(4.0 * wall.x + 3.0 * t);
        var hum: f32 = sin(14.0 * wall.x - 6.0 * t) + 0.47 * sin(31.0 * wall.x + 5.0 * t);
        var spark: f32 = ridge(cos(4.0 * wall.x - 7.0 * t));
        var wave: f32 = abs(arc - 0.037 * hum) - 0.48 - 0.21 * cos(3.0 * wall.x + 4.0 * t);
        col = pigment(-0.096) * (0.042 + 0.26 * bell(2.02 * arc));
        col += pigment(0.16) * (0.098 + 0.72 * spark) * bell(6.8 * wave);
        col += pigment(0.42) * (0.25 + 1.29 * spark) * bell(27.0 * (arc - 0.086 * hum));
        col += vec3f(0.28 * spark * bell(58.0 * (arc - 0.086 * hum)));
        col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * envelope * smoothstep(0.0, 0.24, entry);
        col = 0.52 * col + 0.79 * basin(windowUV, t, 0.43, -0.34, 0.7);
        var gridUV: vec2f = vista + vec2f(0.08 * cos(t), 0.81);
        var corona: f32 = 0.52 + 0.41 * sin(t * 4.0);
        var lightning: f32 = abs(gridUV.y - 0.84 + 0.33 * sin(1.8 * gridUV.x + t) + 0.14 * sin(8.0 * gridUV.x + 3.0 * t) + 0.29 * vaporAt(9.0 * gridUV + vec2f(cos(2.0 * t + gridUV.y), sin(t - 4.73 * gridUV.x))));
        col += pigment(-0.13) * (0.09 + 0.32 * corona) * bell(2.0 * (gridUV.y - 0.8));
        col += (pigment(-0.11) + vec3f(0.26)) * corona * (2.16 * bell(177.0 * lightning) + 0.77 * bell(14.0 * lightning));
        var slack: f32 = 1.31 * 1.31 - gridUV.x * gridUV.x;
        var wire: f32 = gridUV.y - 1.238 + slack * (0.288 + 0.032 * sin(3.0 * t) + 0.044 * 0.24f);
        var ropeY: f32 = wire + 0.052 * (1.0 - step(-0.026,wire));
        var rope: f32 = abs(ropeY);
        var spec: f32 = sqrt(max(0.0,1.0 - rope * rope * 7311.0));
        var clamps: f32 = abs(fract(8.0 * gridUV.x) - 0.5);
        var power: f32 = ridge(cos(gridUV.x * 6.31 - 5.0 * t));
        col = mix(col, pigment(0.458) * (0.062 + 0.17 * spec + (0.72 + power) * bell(476.0 * (ropeY - 0.008 * spec))), 1.0 - smoothstep(0.008, 0.014, rope));
        col += pigment(0.472) * bell(34.0 * length(vec2f(0.155 * clamps, wire))) * (0.31 + 1.86 * power);
        col = tessellate(col, gridUV, t, 0.39, -drift.x);
        col = terminal(col, vec2f(abs(gridUV.x) - 1.31, gridUV.y), t + 0.29 * smoothstep(-1.0, 1.0, gridUV.x));
    }
    var haze: vec3f = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var n: vec3f = grad / max(length(grad), 0.000001);
        var v: vec3f = reflect(ray, n);
        var rim: f32 = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        var s: f32 = v.y - v.x;
        var contact: f32 = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        var diffuse: f32 = clamp(dot(n, key), 0.0, 1.0);
        var sheen: f32 = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        var specular: f32 = ridge(max(dot(v, key), 0.0));
        var cut: f32 = cell(1.91 * hit.y - 5.0 * t / TAU);
        var line: f32 = bell(cut / (0.019 + 0.048 * 0.16f + 3.4 * pixel));
        var shade: f32 = smoothstep(-0.97, 0.64, pos.z);
        var tint: f32 = 0.104 * hit.y + 0.058 * s + 0.101 * sin(3.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16f) * line);
        col += vec3f(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        var fresnel: f32 = 0.05 + 0.95 * rim * rim * rim * rim;
        var horizonLight: f32 = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        var aperture: f32 = 0.026 + 3.7 * pixel;
        var dispersion: vec3f = (vec3f(horizonLight) + vec3f(-0.022, 0.0, 0.031) * rim) / aperture;
        var skylight: vec3f = vec3f(1.0) / (vec3f(1.0) + dispersion * dispersion);
        var stripFlash: f32 = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.460 + 0.22 * diffuse;
        col += 1.070 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        var charge: f32 = ridge(cos(6.0 * hit.y - 6.0 * t));
        var bands: f32 = bell(19.0 * cell(5.4 * hit.y + 7.0 * t / TAU));
        col += pigment(0.47) * (0.26 + 2.4 * charge) * (0.33 + bands);
        col += vec3f(1.07 * charge * bands);
        // Thin brass ferrules run along each live strand.
        var coupler: f32 = abs(cell(3.4 * hit.y));
        var collar: f32 = 1.0 - smoothstep(0.056, 0.082 + 7.0 * pixel, coupler);
        var joint: f32 = bell((coupler - 0.092) / (0.021 + 5.0 * pixel));
        var surge: f32 = ridge(cos(5.9 * hit.y - 7.0 * t));
        col = mix(col, pigment(0.479) * (0.35 + 1.8 * sheen + 1.43 * diffuse), collar);
        col += joint * (vec3f(0.41) + pigment(0.461) * (0.57 + 3.43 * surge));
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        var arcSkin: f32 = 0.18 + 0.82 * ridge(cos(67.0 * pos.x + 35.0 * pos.y - t * 6.0));
        col += pigment(-0.097) * arcSkin * (rim + 0.53 * specular);
        col = mix(haze, col * 0.72, coverage);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2f(windowUV.x / 1.07, windowUV.y), 3.11 + 0.144 * sin(4.0 * t), 2.9) * vec2f(1.07, 1.0); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2f(windowUV.x / 1.07, windowUV.y), 3.11 + 0.144 * sin(4.0 * t), 4.35) * vec2f(1.07, 1.0); }
    var flowUV: vec2f = nearWindow + vec2f(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    var motes: f32 = 0.46 + 0.64 * 0.16f + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
