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

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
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

// Surface distance, inlay coordinate and material mask.
fn field(atPoint: vec3f, t: f32) -> vec3f {
    var q: vec3f = vec3f(atPoint.xy, atPoint.z + 0.5);
    var local: vec3f = fract(q) - vec3f(0.5);
    var layer: vec3f = floor(q);
    // The grid advances in quarter turns. The indexed phase keeps all trigonometry uniform.
    var sector: f32 = fract(0.25 * (layer.y + layer.z));
    var swing: f32 = mix(cos(3.0 * t), sin(3.0 * t), step(0.25, fract(sector * 2.0)));
    swing *= 1.0 - 2.0 * step(0.5, sector);
    var radius: f32 = 0.121 + 0.068 * bass + 0.024 * swing;
    var offset: f32 = local.x - 0.181 * swing;
    var sq: vec3f = local * local;
    var yz: f32 = sq.y + sq.z;
    var rail: f32 = sqrt(min(yz, sq.x + min(sq.y, sq.z))) - 0.014;
    var stopX: f32 = abs(local.x) - 0.356;
    var stops: f32 = sqrt(yz + stopX * stopX) - 0.031;
    var globe: f32 = sqrt(yz + offset * offset) - radius;
    var inset: f32 = sqrt(yz) - radius;
    var collar: f32 = sqrt(inset * inset + offset * offset) - 0.009;
    var d: f32 = min(min(globe, collar), min(rail, stops));
    // Ring rows have an even depth index, so their tilt only changes sign.
    if (fract(0.25 * (layer.z + 2.0 * layer.y)) < 0.125) {
        var tilt: f32 = 0.57 * sin(2.0 * t);
        var signY: f32 = 1.0 - 2.0 * step(0.5, fract(0.5 * layer.y));
        var hoop: vec2f = rot(vec2f(local.y, local.z * signY), tilt);
        var arc: f32 = sqrt(hoop.x * hoop.x + offset * offset) - radius - 0.063;
        d = min(d, sqrt(arc * arc + hoop.y * hoop.y) - 0.012);
    }
    var mark: f32 = offset / radius;
    return vec3f(d, mark, smoothstep(-0.012, 0.01, rail - min(globe, collar)));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var bob: vec2f = vec2f(0.186 * cos(3.0 * t), 0.21 * sin(2.0 * t));
    var origin: vec3f = vec3f(bob, (16.0 * t + 0.91 * sin(4.0 * t)) / TAU);
    var turn: f32 = 0.43 * sin(2.0 * t) + 0.56 * mid + t;
    var view: vec2f = rot(p, turn) + vec2f(0.19 * cos(t), 0.14 * sin(3.0 * t));
    var rd: vec3f = normalize(vec3f(view, 1.24));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    // The camera is in the clear central cell. Skip the guaranteed empty interval.
    var travel: f32 = 0.171;
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 49; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.675 * pixel || travel > 8.74) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.998);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.375 * travel) * (1.0 - smoothstep(7.45, 8.74, travel));
    var silk: f32 = bell(2.7 * length(view));
    col = pigment(-0.176) * (0.016 + haze * (0.18 + 0.56 * glow) + 0.13 * silk);
    col += pigment(-0.296) * 0.16 * (1.0 - fog) * silk;
    if (travel < 8.74 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.675, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        var e: vec2f = vec2f(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        var grad: vec3f = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        var normal: vec3f = grad / max(0.000001, length(grad));
        var contact: f32 = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        var key: vec3f = normalize(vec3f(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        var diffuse: f32 = max(0.0, dot(normal, key));
        var facing: f32 = clamp(dot(normal, -rd), 0.0, 1.0);
        var rim: f32 = (1.0 - facing) * (1.0 - facing);
        var reflection: vec3f = reflect(rd, normal);
        var specular: f32 = ridge(dot(reflection, key));
        var sheen: f32 = bell(6.7 * (reflection.y - 0.51));
        var mark: f32 = hit.y;
        var material: f32 = hit.z;
        var stripe: f32 = 0.044 + pixel * 5.0;
        var seam: f32 = bell(mark / stripe) * 0.044 / stripe;
        var cage: vec3f = floor(vec3f(pos.xy, pos.z + 0.5));
        var variety: f32 = sin(2.1 * cage.x + 3.3 * cage.y + cage.z * TAU / 8.0);
        var tint: f32 = mix(-0.307, 0.166, smoothstep(-0.68, 0.38, variety));
        var trim: f32 = bell(14.0 * (reflection.y - 0.24 + 0.33 * reflection.x));
        var tracer: f32 = ridge(cos(TAU * (pos.x + pos.y + pos.z) - 4.0 * t));
        var metal: vec3f = pigment(0.19) * (0.31 + 0.54 * diffuse + specular);
        metal += (pigment(-0.33) + vec3f(0.4)) * (0.47 + treble) * tracer;
        var jewel: vec3f = pigment(tint) * (0.44 + 1.35 * diffuse + 0.57 * sheen);
        jewel += pigment(tint - 0.13) * (rim * 1.25 + 0.68 * trim);
        jewel += vec3f(0.78 * trim + 1.7 * specular * specular);
        jewel += (pigment(0.25) + vec3f(0.46)) * (0.54 + treble) * seam;
        var surface: vec3f = mix(metal, jewel, material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.x - 0.25 * reflection.y - 0.4;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(27.5 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.236) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        var reflected: vec2f = pos.xy + reflection.xy * 0.69;
        var wire: vec2f = abs(vec2f(cell(reflected.x - 0.5), cell(reflected.y - 0.5)));
        var web: f32 = bell(min(wire.x, wire.y) * 68.0);
        var node: f32 = bell(length(wire) * 11.0);
        surface += (pigment(tint + 0.357) + vec3f(0.29)) * (0.44 * web + 0.84 * node) * material * (0.27 + rim);
        var shell: vec3f = pos - cage - vec3f(0.5, 0.5, 0.0);
        var longitude: f32 = angleOf(shell.yz);
        var numerals: f32 = bell(9.7 * cell(14.0 * longitude / TAU));
        var band: f32 = bell(13.0 * (abs(mark) - 0.297));
        var stopLight: f32 = bell(20.0 * (abs(shell.x) - 0.356));
        var master: f32 = 0.5 + 0.5 * cos(TAU * cage.z / 4.0 + TAU * cage.y * 0.5);
        surface *= 0.47 + 0.29 * material + 0.23 * master;
        surface += (pigment(0.243) + vec3f(0.38)) * (0.56 + 1.05 * numerals) * band * material;
        surface += pigment(0.166) * 0.43 * stopLight * (1.0 - material);
        surface += pigment(0.183) * master * rim * ridge(cos(3.0 * longitude + 2.0 * t));
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(0.26) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        if (depth >= travel * rd.z) { break; }
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.196 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.196;
        var dustRadius: f32 = 0.0039 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        if (max(abs(speck.x), abs(speck.y)) >= 1.25 * (dustRadius + spread)) { continue; }
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck)) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.68, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
