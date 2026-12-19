const nmExtendedColor: bool = false;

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
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> oxidation: f32;
@group(0) @binding(7) var<uniform> buffing: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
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

fn peenHash(ij: vec2i) -> vec4f {
    var bits: u32 = u32(ij.x) * 1597334677u + u32(ij.y) * 3812015801u + 374761393u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    bits ^= bits >> 16u;
    return vec4f(f32(bits & 255u), f32((bits >> 8u) & 255u), f32((bits >> 16u) & 255u), f32(bits >> 24u)) / 255.0;
}

// Value noise and its two partial derivatives, for pitted oxide.
fn peenGrain(q: vec2f) -> vec3f {
    var id: vec2f = floor(q);
    var f: vec2f = fract(q);
    var u: vec2f = f * f * (vec2f(3.0) - 2.0 * f);
    var du: vec2f = 6.0 * f * (vec2f(1.0) - f);
    var a: f32 = peenHash(vec2i(id)).x;
    var b: f32 = peenHash(vec2i(id + vec2f(1.0, 0.0))).x;
    var c: f32 = peenHash(vec2i(id + vec2f(0.0, 1.0))).x;
    var d: f32 = peenHash(vec2i(id + vec2f(1.0))).x;
    var lo: f32 = mix(a, b, u.x);
    var hi: f32 = mix(c, d, u.x);
    return vec3f(mix(lo, hi, u.y), du.x * mix(b - a, d - c, u.y), du.y * (hi - lo));
}

// Height, slope and impression depth on a flexing sheet. Blend the
// overlapping hammer faces with their derivatives to roll the seams.
fn peenedSheet(q: vec2f, wind: vec2f) -> vec4f {
    var a: vec2f = q.yx * vec2f(1.19, 0.92) + 0.37 * wind;
    var b: vec2f = q.yx * vec2f(2.48, 2.97) + vec2f(0.7, 3.5);
    var u: vec2f = q + 0.135 * sin(a) + 0.038 * sin(b);
    var shear: vec2f = vec2f(0.16065, 0.1242) * cos(a) + vec2f(0.09424, 0.11286) * cos(b);
    var origin: vec2f = floor(u + vec2f(0.5));
    var impression: vec3f = vec3f(0.0);
    for (var i: i32 = 0; i < 9; i++) {
        var id: vec2f = origin + vec2f(f32(i % 3), f32(i / 3)) - vec2f(1.0);
        var seed: vec4f = peenHash(vec2i(id)) - vec4f(0.5);
        var r: vec2f = u - id - 0.71 * seed.xy;
        var axes: vec2f = vec2f(0.424) + 0.093 * vec2f(seed.w, -seed.w);
        var curve: vec2f = axes * r + 0.093 * seed.z * r.yx;
        var dent: f32 = 0.245 + 0.145 * seed.z - dot(r, curve);
        var h: f32 = clamp(0.5 + (dent - impression.x) * 9.0, 0.0, 1.0);
        impression = mix(impression, vec3f(dent, -2.0 * curve), h);
        impression.x += (h * (1.0 - h)) / 18.0;
    }
    var rim: f32 = (impression.x - 0.065) * 21.0;
    var bevel: f32 = 1.0 / (1.0 + rim * rim);
    var slope: vec2f = impression.yz + shear.yx * impression.zy;
    slope *= -1.0 - 0.63 * rim * bevel * bevel;
    var ax: vec2f = vec2f(0.54, -0.93);
    var ay: vec2f = vec2f(1.19, 0.65);
    var flute: f32 = dot(q, ax) + 0.74 * wind.x;
    var hollow: f32 = dot(q, ay) + 0.61 * wind.y;
    var z: f32 = 0.171 - impression.x + 0.015 * bevel + 0.192 * sin(flute) + 0.106 * cos(hollow);
    slope += 0.192 * cos(flute) * ax - 0.106 * sin(hollow) * ay;
    return vec4f(z, slope, impression.x);
}

// Follow the actual height field toward the grazing strip light.
fn peenShadow(hit: vec3f, light: vec3f, wind: vec2f) -> f32 {
    var blocked: f32 = 0.0;
    var travel: f32 = 0.104;
    for (var i: i32 = 0; i < 5; i++) {
        var probe: vec3f = hit + travel * light;
        var gap: f32 = peenedSheet(probe.xy, wind).x - probe.z - 0.012;
        blocked = max(blocked, smoothstep(-0.15, 0.27, gap / travel));
        travel *= 1.94;
    }
    return 1.0 - 0.90 * blocked;
}

// Each shallow cut has its own taper, curvature, and burnished edge.
fn peenCut(q: vec2f, pixel: f32) -> vec2f {
    var id: vec2f = floor(q);
    var f: vec2f = fract(q) - vec2f(0.5);
    var mark: vec4f = peenHash(vec2i(id));
    var x: f32 = f.x;
    var y: f32 = f.y - (mark.y - 0.5) * 0.46 - x * (0.48 * (mark.x - 0.5) + (mark.w - 0.5) * x);
    var fade: f32 = 1.0 - smoothstep(0.09 + 0.23 * mark.z, 0.497, abs(x));
    var w: f32 = 0.013 + mark.w * 0.048;
    var radius: f32 = w + pixel;
    var d: f32 = y / radius;
    var mask: f32 = fade * (w / radius) * (1.0 - smoothstep(0.0, 1.3, abs(d)));
    return vec2f(mask, d * mask);
}

// Reflection of an elongated studio strip, widened by the local patina.
fn peenStrip(r: vec3f, light: vec3f, rough: f32) -> f32 {
    var tangent: vec3f = normalize(vec3f(-light.y, light.x, 0.0));
    var u: f32 = dot(r, tangent);
    var v: f32 = dot(r, cross(light, tangent));
    var span: f32 = smoothstep(0.08, 0.62, dot(r, light)) * (1.0 - smoothstep(0.56, 0.91, abs(u)));
    var broad: f32 = 1.0 / (1.0 + 12.0 * v * v);
    var bar: f32 = 1.0 - smoothstep(0.033, 0.113 + 0.175 * rough, abs(v));
    var glint: f32 = 1.0 - smoothstep(0.0, 0.038 + 0.06 * rough, abs(v + 0.167));
    return span * (0.27 * broad + (1.0 - 0.82 * rough) * (bar + 0.39 * glint));
}

// Continue the perspective divide smoothly through grazing angles.
fn sheetFront(z: f32, edge: f32) -> f32 {
    if (z >= edge) { return z; }
    return 0.5 * edge * (1.0 + 1.0 / (3.0 - 2.0 * z / edge));
}

fn sheetRay(ray: vec3f, eye: vec3f) -> vec3f {
    // Extend along the authored optical axis to keep the same film coordinates.
    var axial: f32 = -ray.z / eye.z;
    if (axial >= 0.2) { return ray; }
    return ray - eye * (sheetFront(axial, 0.2) - axial);
}

struct SheetView { eye: vec3f, ray: vec3f, ahead: vec3f }

fn sheetView(eye: vec3f, ray: vec3f, up: vec3f, distanceToSheet: f32) -> SheetView {
    // The effect's own rotation has already been applied to the film.
    var roll: f32 = rotation * PI / 180.0;
    var cameraRight: vec3f = vec3f(cos(roll), sin(roll) * up.yz);
    var cameraUp: vec3f = vec3f(-sin(roll), cos(roll) * up.yz);
    var ahead: vec3f = -eye / distanceToSheet;
    var movedEye: vec3f = rigOrigin(eye, cameraRight, cameraUp, ahead, distanceToSheet);
    movedEye.z = sheetFront(movedEye.z, 0.5 * eye.z);
    var filmRay: vec3f = (ray + eye) * rigFov() - eye;
    var movedRay: vec3f = sheetRay(rigDirection(filmRay, cameraRight, cameraUp, ahead), eye);
    var forward: vec3f = rigDirection(ahead, cameraRight, cameraUp, ahead);
    return SheetView(movedEye, movedRay, forward);
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var wind: vec2f = motion * vec2f(cos(t), sin(t));
    var scale: f32 = 5.71;
    var sn: f32 = 0.302 + 0.064 * wind.x;
    var cs: f32 = sqrt(1.0 - sn * sn);
    var eye: vec3f = scale * 1.88 * vec3f(0.0, -sn, cs);
    var ray: vec3f = scale * vec3f(p.x, cs * p.y, sn * p.y) - eye;
    var drift: vec2f = vec2f(0.39 * wind.y, 0.24 * wind.x) + vec2f(1.72, -2.25);
    var distanceToSheet: f32 = scale * 1.88;
    var forward: vec3f = vec3f(0.0, sn, -cs);
    if (rigChanged()) {
        var camera: SheetView = sheetView(eye, ray, vec3f(0.0, cs, sn), distanceToSheet);
        eye = camera.eye;
        ray = camera.ray;
        forward = camera.ahead;
    } else {
        ray = sheetRay(ray, eye);
    }
    var incline: vec2f = ray.xy / ray.z;
    var origin: vec2f = drift + eye.xy - incline * eye.z;
    var pixel: f32 = scale * eye.z / (-ray.z * fullResolution.y);
    if (rigChanged()) { pixel *= rigFov(); }

    // Intersect the perspective ray with successive tangent planes.
    var z: f32 = 0.0;
    for (var i: i32 = 0; i < 3; i++) {
        var probe: vec4f = peenedSheet(origin + incline * z, wind);
        z += (probe.x - z) / max(0.56, 1.0 - dot(probe.yz, incline));
    }
    var q: vec2f = origin + incline * z;
    var sheet: vec4f = peenedSheet(q, wind);
    var key: vec3f = normalize(vec3f(-0.93 + 0.21 * wind.y, 0.39 + 0.43 * wind.x, 0.296 + 0.159 * wind.y));
    var fill: vec3f = normalize(vec3f(0.89 + 0.17 * wind.x, 0.09 - 0.67 * wind.y, 0.59 - 0.23 * wind.x));
    var visibility: f32 = peenShadow(vec3f(q, sheet.x), key, wind);

    // Exposed crowns polish bright. Dark oxide collects in the bowls
    // before the blue and green salts develop across it.
    var sharp: f32 = 1.0 - smoothstep(0.01, 0.043, pixel);
    var dust: f32 = 1.0 - smoothstep(0.004, 0.014, pixel);
    var bloom: vec3f = peenGrain(0.68 * q);
    var cloud: vec3f = peenGrain(1.61 * q + vec2f(bloom.x));
    var pits: vec3f = peenGrain(5.34 * q + vec2f(1.13 * cloud.x));
    var grit: vec3f = peenGrain(21.5 * q);
    var specks: vec3f = peenGrain(61.3 * q);
    var mottling: f32 = 0.43 * bloom.x + 0.25 * cloud.x + 0.19 * pits.x + 0.13 * mix(0.5, grit.x, sharp);
    var stain: f32 = mottling + 0.559 * (oxidation - 0.5) + (sheet.w - 0.165) * 0.54 + 0.09 * (specks.x - 0.5) * dust;
    var oxide: f32 = smoothstep(0.439, 0.626, stain);
    var salts: f32 = smoothstep(0.542, 0.652, stain);
    var brush: vec2f = vec2f(0.92 * q.x - 0.392 * q.y, 0.392 * q.x + 0.92 * q.y);
    brush.y += 0.083 * sin(1.73 * brush.x);
    var scoring: vec2f = peenCut(brush * vec2f(1.21, 7.1), 7.1 * pixel);
    var nicks: vec2f = peenCut(vec2f(2.43 * q.y, 12.9 * q.x), 12.9 * pixel);
    var cuts: f32 = scoring.x + 0.75 * nicks.x;
    var finish: f32 = 0.26 + 0.95 * detail;
    var textureSlope: vec2f = 0.031 * pits.yz + sharp * 0.089 * grit.yz + dust * 0.126 * specks.yz;
    var scratches: vec2f = vec2f(0.392, 0.92) * scoring.y + vec2f(0.82 * nicks.y, 0.0);
    var slope: vec2f = sheet.yz + finish * (textureSlope * (0.31 + 1.63 * salts) + 0.96 * scratches);
    var normal: vec3f = normalize(vec3f(-slope, 1.0));
    var view: vec3f = normalize(-ray);
    var r: vec3f = reflect(-view, normal);
    var rough: f32 = clamp(0.095 + 0.65 * (0.5 - buffing) + 0.51 * oxide + 0.21 * pits.x + 0.24 * cuts + 2.35 * pixel, 0.0, 1.0);
    var warm: f32 = peenStrip(r, key, rough) * visibility;
    var cool: f32 = peenStrip(r, fill, rough);
    var grazing: f32 = 1.0 - clamp(dot(normal, view), 0.0, 1.0);
    var cavity: f32 = 1.0 - 0.43 * smoothstep(0.04, 0.303, sheet.w);
    var keyDot: f32 = max(0.0, dot(normal, key)) * visibility;
    var fillDot: f32 = max(0.0, dot(normal, fill));
    var copper: vec3f = mix(vec3f(0.97, 0.342, 0.109), vec3f(0.381, 0.068, 0.037), oxide);
    copper = mix(copper, vec3f(0.94, 0.83, 0.71), grazing * grazing * grazing);
    var amber: vec3f = vec3f(1.0, 0.853, 0.715);
    var blue: vec3f = vec3f(0.287, 1.04, 2.18);
    var sky: f32 = smoothstep(-0.46, 0.81, r.y - 0.34 * r.x);
    var studio: f32 = 0.049 + 0.225 * sky * sky + 0.135 * keyDot + 0.049 * fillDot;
    var metal: vec3f = copper * studio * cavity;
    var strips: vec3f = 2.47 * amber * warm + 1.71 * blue * cool;
    metal += mix(copper, vec3f(1.0), 0.14) * strips * (0.32 + 1.26 * lighting);
    var grain: f32 = sharp * (grit.x - 0.5) + dust * (specks.x - 0.5);
    var blueGreen: f32 = smoothstep(0.26, 0.74, 0.41 * cloud.x + 0.59 * pits.x);
    var patina: vec3f = mix(vec3f(0.016, 0.137, 0.142), vec3f(0.155, 0.59, 0.409), blueGreen);
    patina *= cavity * (0.36 + 0.85 * keyDot + 0.43 * fillDot);
    patina += 0.029 * strips;
    var color: vec3f = mix(metal, patina, salts);
    color *= 1.0 + finish * (grain * (0.19 + 0.64 * salts) - 0.42 * cuts);
    color += finish * cuts * vec3f(0.23, 0.097, 0.041) * (0.27 + keyDot);
    color = max(vec3f(0.0), color);
    var radiance: vec3f = color;
    color = color * (2.51 * color + vec3f(0.03)) / (color * (2.43 * color + vec3f(0.59)) + vec3f(0.14));
    var depth: f32 = 0.45 + 0.184 * ((q.y - drift.y) * sn - sheet.x * cs);
    if (rigChanged()) {
        var hit: vec3f = vec3f(q - drift, sheet.x);
        depth = 0.45 + 0.184 * (dot(hit - eye, forward) - distanceToSheet);
    }
    if (nmExtendedColor) { return vec4f(sqrt(max(color, vec3f(0.0))) + nmHighlight(radiance), clamp(depth, 0.0, 1.0)); }
    return vec4f(sqrt(clamp(color, vec3f(0.0), vec3f(1.0))), clamp(depth, 0.0, 1.0));
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
