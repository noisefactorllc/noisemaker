const nmExtendedColor: bool = false;

// Linear Display P3 to linear sRGB (D65).
fn nmP3Linear(c: vec3f) -> vec3f {
    return vec3f(dot(c.rg, vec2f(1.22493995, -0.224940095)),
                dot(c.rg, vec2f(-0.042056822, 1.04205693)),
                dot(c, vec3f(-0.019637657, -0.078635984, 1.09827363)));
}

// Keep the authored primaries through the optics, then return signed, encoded sRGB.
fn nmP3ToWorking(c: vec3f) -> vec3f {
    var m: vec3f = abs(c);
    var decoded: vec3f = sign(c) * select(pow((m + vec3f(0.055)) / 1.055, vec3f(2.4)), m / 12.92, m <= vec3f(0.04045));
    var rgb: vec3f = nmP3Linear(decoded);
    m = abs(rgb);
    return sign(rgb) * select(1.055 * pow(m, vec3f(1.0 / 2.4)) - vec3f(0.055), m * 12.92, m <= vec3f(0.0031308));
}

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> shape: f32;
@group(0) @binding(6) var<uniform> relief: f32;
@group(0) @binding(7) var<uniform> motion: f32;
@group(0) @binding(8) var<uniform> hueRotation: f32;
@group(0) @binding(9) var<uniform> tileOffset: vec2f;
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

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


const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn px() -> f32 {
    return 2.0 / (fullResolution.y * zoom);
}

fn rot(p: vec2f, a: f32) -> vec2f {
    return cos(a) * p + sin(a) * vec2f(-p.y, p.x);
}

fn box2(p: vec2f, b: vec2f) -> f32 {
    var q: vec2f = abs(p) - b;
    return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0);
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(a: f32) -> f32 {
    return 0.5 + 0.5 * cos(a);
}

fn aa(dist: f32, width: f32) -> f32 {
    var w: f32 = max(0.000001, width);
    return 1.0 - smoothstep(-w, w, dist);
}

// A zero motion setting holds the default animation at the selected phase.
fn travelAmount() -> f32 {
    if (motion == 0.0) { return 0.72; }
    return motion;
}

fn packedSphere(id: vec2f, tier: f32, t: f32) -> vec4f {
    var wave: f32 = 2.0 * t + 1.431 * id.x - 1.073 * id.y + 1.46 * cos(t - 1.08 * length(id));
    var radius: f32 = 0.446 + 0.016 * cos(wave);
    var height: f32 = 0.231 * travelAmount() * sin(wave) + 0.054 * cos(t + 2.3 * id.y);
    if (tier == 1.0) {
        radius = 0.111 + 0.099 * shape + 0.018 * cos(wave + t);
        height = 0.067 - 0.412 * travelAmount() * sin(wave);
    }
    if (tier == 2.0) {
        radius = 0.421;
        height = -1.24;
    }
    return vec4f(id, height, radius);
}

fn sphereDye(id: vec2f, tier: f32, t: f32) -> vec3f {
    var wave: f32 = pulse(1.431 * id.x - 1.073 * id.y + 2.0 * t);
    var pat: f32 = fract((id.x + 2.0 * id.y) / 3.0 + 0.17);
    var base: vec3f = mix(vec3f(0.012, 0.063, 0.131), vec3f(0.017, 0.713, 0.629), wave);
    if (pat > 0.60) { base = mix(vec3f(0.581, 0.194, 0.128), vec3f(1.41, 0.926, 0.613), wave); }
    if (tier == 1.0) { base = mix(vec3f(1.13, 0.129, 0.024), vec3f(1.41, 0.617, 0.063), wave); }
    return base;
}

fn pattern(p: vec2f, t: f32) -> vec3f {
    var swing: f32 = travelAmount() * (0.13 * sin(t));
    var sway: f32 = travelAmount() * (0.86 + 0.14 * cos(2.0 * t));
    var panel: vec2f = rot(p, 0.59 + 0.252 * swing);
    var tilt: vec2f = vec2f(0.181 + 0.226 * sway, -0.259 + 0.151 * swing);
    var view: vec3f = normalize(vec3f(tilt, 1.0));
    var right: vec3f = normalize(vec3f(1.0, 0.0, -tilt.x));
    var up: vec3f = cross(view, right);
    var origin: vec3f = 2.29 * (right * panel.x + up * panel.y);
    if (rigChanged()) {
        var filmRight: vec3f = normalize(rigDirection(right, right, up, -view));
        var normalView: vec3f = -rigDirection(-view, right, up, -view);
        // Keep the projected footprint within the cells tested by the analytic solver.
        tilt = normalView.xy / max(max(0.0001, normalView.z), length(normalView.xy) / 1.25);
        var rigView: vec3f = normalize(vec3f(tilt, 1.0));
        var filmX: vec3f = normalize(filmRight - rigView * dot(filmRight, rigView) + 0.000001 * right);
        var filmY: vec3f = cross(rigView, filmX);
        var centerEye: vec3f = rigOrigin(view * 2.0, right, up, -view, 2.0);
        origin = centerEye + rigFov() * (filmX * dot(origin, right) + filmY * dot(origin, up));
        view = rigView;
    }
    var drift: vec2f = vec2f(0.74 * swing, 0.53 * sway + 0.046 * travelAmount() * sin(2.0 * t));
    var baseXY: vec2f = origin.xy - origin.z * tilt + drift;
    var w: f32 = max(0.00015, px() * 1.52);
    var ball: vec4f = vec4f(0.0);
    var zHit: f32 = -3.0;
    var depth: f32 = 0.0;
    var coverage: f32 = 0.0;
    // At each layer's mean depth the sphere and its excursion project less
    // than one pitch along either axis. Test all four bracketing sites.
    for (var layer: i32 = 0; layer < 3; layer++) {
        var tier: f32 = f32(layer);
        var shifted: f32 = min(tier, 1.0);
        var bed: f32 = min(0.0, 1.0 - tier) * 1.24;
        var offset: vec2f = vec2f(0.5 * shifted);
        var cellId: vec2f = floor(baseXY + tilt * bed - offset) + offset;
        for (var j: i32 = 0; j < 4; j++) {
            var id: vec2f = cellId + vec2f(fract(0.5 * f32(j)) * 2.0, floor(0.5 * f32(j)));
            var b: vec4f = packedSphere(id, tier, t);
            var delta: vec3f = b.xyz - vec3f(baseXY, 0.0);
            var projection: f32 = dot(delta, view);
            var radial: vec3f = delta - projection * view;
            var r2: f32 = dot(radial, radial);
            var chord: f32 = b.w * b.w - r2;
            if (chord >= -2.0 * b.w * w) {
                var z: f32 = view.z * (projection + sqrt(max(chord, 0.0)));
                if (z > zHit) {
                    ball = b;
                    depth = tier;
                    zHit = z;
                    coverage = aa(sqrt(r2) - b.w, w);
                }
            }
        }
    }
    var ground: vec3f = vec3f(0.008, 0.012, 0.029);
    if (zHit < -2.0) { return sqrt(ground); }
    var pos: vec3f = vec3f(baseXY + zHit * tilt, zHit);
    var n: vec3f = normalize(pos - ball.xyz);
    var mirror: vec3f = reflect(-view, n);
    var sun: vec3f = normalize(vec3f(-0.673 + 0.191 * swing, 0.682, 0.92));
    var base: vec3f = sphereDye(ball.xy, depth, t);
    var exposure: f32 = 1.0;
    var occlusion: f32 = 0.0;
    var reflectionDepth: f32 = 0.0;
    var reflected: vec3f = vec3f(0.0);
    // Integrate the solid angles of nearby spheres for contact and reflections.
    for (var layer: i32 = 0; layer < 2; layer++) {
        var tier: f32 = f32(layer);
        var offset: vec2f = vec2f(0.5 * tier);
        var corner: vec2f = floor(pos.xy - offset) + offset;
        for (var j: i32 = 0; j < 4; j++) {
            var id: vec2f = corner + vec2f(fract(0.5 * f32(j)) * 2.0, floor(0.5 * f32(j)));
            var b: vec4f = packedSphere(id, tier, t);
            var diff: vec3f = b.xyz - pos;
            var dist: f32 = max(length(diff), 0.001);
            var dir: vec3f = diff / dist;
            var width: f32 = b.w / dist;
            var facing: f32 = dot(dir, n);
            var visible: f32 = smoothstep(-0.93, 0.08, facing);
            var cover: f32 = max(0.0, 1.0 - width * width);
            var cut: f32 = sqrt(cover);
            var shadow: f32 = smoothstep(cut - 0.131, cut + 0.043, dot(dir, sun));
            exposure *= 1.0 - 0.92 * shadow * visible;
            occlusion += width * width * max(0.0, facing + 0.28 * width);
            var shine: f32 = visible * smoothstep(cut - 0.039, cut + 0.022, dot(dir, mirror));
            reflected += shine * sphereDye(id, tier, t);
            reflectionDepth += shine;
        }
    }
    var fine: f32 = 1.0 - step(0.5, abs(depth - 1.0));
    var facing: f32 = max(0.0, dot(view, n));
    var fresnel: f32 = (1.0 - facing) * (1.0 - facing);
    var shade: f32 = 0.051 + 0.96 * exposure * max(0.0, dot(n, sun));
    var contact: f32 = 1.0 / (1.0 + 1.56 * occlusion);
    var lobe: f32 = max(0.0, dot(sun, mirror));
    var strip: f32 = bell(6.73 * (mirror.y + 0.213 * mirror.x - 0.481));
    var glass: f32 = smoothstep(0.02, 0.27, mirror.z) * strip;
    var softbox: f32 = aa(box2(mirror.xy - vec2f(0.439, 0.289), vec2f(0.087, 0.259)), 0.046);
    var edgeLight: f32 = bell(11.0 * (mirror.x + 0.87));
    var glint: f32 = lobe * lobe * lobe * lobe;
    glint *= glint;
    glint *= glint;
    var studio: vec3f = vec3f(1.0, 0.863, 0.627) * (0.31 * glass + exposure * 2.46 * glint * glint);
    studio += vec3f(0.438, 0.71, 1.0) * (1.07 * softbox + 0.53 * edgeLight);
    studio += vec3f(0.101, 0.283, 0.368) * smoothstep(-0.7, 0.06, mirror.y);
    var reflection: vec3f = mix(studio, reflected / max(reflectionDepth, 1.0), min(0.798, reflectionDepth));
    var color: vec3f = base * mix(0.64, shade, relief);
    color += relief * reflection * (vec3f(0.221 + 0.867 * fresnel) + base * (0.59 + 0.37 * fine));
    color *= mix(1.0, contact, relief);
    color *= mix(1.0, 0.191, step(1.5, depth));
    var mapped: vec3f = vec3f(1.0) - exp(-1.53 * mix(ground, color, coverage));
    if (nmExtendedColor) {
        return sqrt(max(mapped, vec3f(0.0))) + nmHighlight(1.53 * mix(ground, color, coverage));
    }
    return sqrt(max(mapped, vec3f(0.0)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * (position.xy + tileOffset) - fullResolution) / (fullResolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    if (motion == 0.0) { t = TAU * fract(phase); }
    var color: vec3f = pattern(rot(p, -rotation * PI / 180.0), t);
    // Rotate chroma around the neutral axis without changing the grays.
    var axis: vec3f = vec3f(0.57735026919);
    var a: f32 = TAU * (hueRotation / 360.0);
    var shifted: vec3f = color * cos(a) + cross(axis, color) * sin(a) + axis * dot(axis, color) * (1.0 - cos(a));
    if (nmExtendedColor) { return vec4f(nmP3ToWorking(shifted), 1.0); }
    return vec4f(clamp(shifted, vec3f(0.0), vec3f(1.0)), 1.0);
}
