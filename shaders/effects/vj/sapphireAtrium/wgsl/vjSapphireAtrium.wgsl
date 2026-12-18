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
    var v: vec2f = vec2f(abs(atPoint.x) - 1.02, cell(atPoint.z));
    var gallery: vec2f = vec2f(abs(atPoint.x) - 2.37, cell(atPoint.z - 0.5));
    var fluteOrigin: vec2f = mix(v, gallery, step(dot(gallery, gallery), dot(v, v)));
    var height: f32 = abs(atPoint.y);
    var crown: f32 = height - 0.86 - 0.14 * bass;
    var radius: f32 = min(length(v), length(gallery));
    var shaft: f32 = radius - 0.167 - 0.035 * height * height;
    var drum: f32 = max(radius - 0.286, abs(crown) - 0.064);
    var cornice: f32 = max(radius - 0.407, 0.31 - crown);
    var pillar: f32 = min(shaft, min(drum, cornice));
    var beam: f32 = max(abs(v.y) - 0.134, 1.26 - height);
    // Staggered ribs support a clerestory above the moving rows of columns.
    var arch: f32 = length(vec2f(atPoint.x * 0.86, max(0.0, atPoint.y - 0.438))) - 0.823;
    var archRib: f32 = max(abs(arch) - 0.041, abs(v.y) - 0.066);
    beam = min(beam, max(archRib, 0.618 - atPoint.y));
    var floorGap: f32 = 1.37 - height;
    var d: f32 = min(pillar, min(beam, floorGap)) - 0.023;
    var mark: f32 = 14.0 * angleOf(fluteOrigin) / TAU;
    return vec3f(d, mark, smoothstep(-0.03, 0.06, min(beam, floorGap) - pillar));
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Glide off-axis so the rows occlude one another on alternating sides.
    var sway: vec2f = vec2f((0.34 + mid * 0.1) * sin(2.0 * t), 0.41 * cos(3.0 * t) - 0.13);
    var origin: vec3f = vec3f(sway, (22.0 * t + 2.2 * sin(2.0 * t)) / TAU);
    var roll: f32 = 0.22 * cos(2.0 * t);
    var view: vec2f = p * cos(roll) + vec2f(-p.y, p.x) * sin(roll) - 0.42 * sway;
    var rd: vec3f = normalize(vec3f(view, 1.23));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var travel: f32 = 0.055;
    var haze: f32 = 0.0;
    var pixel: f32 = 0.0;
    var pos: vec3f = vec3f(0.0);
    var hit: vec3f = vec3f(1.0);
    for (var i: i32 = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        var stride: f32 = max(0.34 * pixel, hit.x * 0.83);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    var fog: f32 = exp(-0.235 * travel);
    var shaftLight: f32 = bell(4.8 * view.x) * bell(2.9 * view.y);
    col = pigment(0.087) * (0.043 + 0.48 * haze * glow);
    col += (vec3f(0.5) + pigment(-0.016)) * 0.89 * shaftLight * (1.0 - fog);
    col += pigment(0.15) * (1.0 - fog) * bell(5.0 * view.y) * 0.27;
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        var coverage: f32 = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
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
        var flute: f32 = cos(TAU * mark);
        var sharp: f32 = ridge(flute) * (1.0 - smoothstep(0.009, 0.043, pixel));
        var cuff: f32 = abs(abs(pos.y) - 0.86 - 0.14 * bass);
        var gold: f32 = bell(41.0 * cuff) + 0.46 * bell(64.0 * (cuff - 0.097));
        var lamp: f32 = 0.53 + 0.47 * sin(0.5 * TAU * pos.z - 1.6 * pos.y);
        var sapphire: vec3f = pigment(0.114) * (0.29 + diffuse + 0.66 * specular);
        sapphire += pigment(-0.035) * ((0.1 + 1.15 * lamp) * (rim + sheen) + (0.27 + treble) * sharp);
        sapphire *= 0.82 + 0.22 * flute + 0.23 * specular;
        sapphire += (pigment(-0.4) + vec3f(0.19)) * (1.34 + diffuse) * gold;
        var seams: f32 = bell(45.0 * cell(pos.z)) + 0.6 * bell(35.0 * cell(1.6 * pos.x));
        var reflectionBand: f32 = bell(6.0 * (abs(pos.x) - 1.02)) * bell(5.0 * cell(pos.z));
        var marble: vec3f = pigment(0.076) * (0.12 + 0.35 * diffuse + 0.68 * seams);
        marble += (vec3f(0.3) + pigment(-0.023)) * (0.23 * rim + 1.9 * reflectionBand);
        var surface: vec3f = mix(marble, sapphire, material) + vec3f(0.87 * specular);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        var bevelWidth: f32 = pixel / max(0.22, facing);
        var spreadLight: f32 = 0.014 + bevelWidth * 1.8;
        var stripPos: f32 = reflection.x + 0.23 * reflection.z - 0.157;
        var strip: f32 = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        var louvers: f32 = 0.54 + 0.46 * cos(27.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.017) + vec3f(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        // Reflect the row of pillars in the polished pavement.
        var reach: f32 = (1.02 - abs(pos.x)) / max(0.082, abs(reflection.x));
        var reflected: vec2f = pos.yz + reflection.yz * reach;
        var reflectedPillar: f32 = 1.0 - smoothstep(0.139, 0.217, abs(cell(reflected.y)));
        var reflectedGold: f32 = bell(13.0 * (abs(reflected.x) - 0.86 - 0.14 * bass));
        var reflectedLight: f32 = 0.56 + 0.44 * cos(TAU * reflected.y * 5.0);
        var imageLight: vec3f = pigment(0.053) * (0.26 + reflectedLight) + pigment(-0.406) * reflectedGold;
        surface *= 1.0 - 0.32 * smoothstep(1.63, 2.18, abs(pos.x));
        surface += imageLight * reflectedPillar * (1.0 - material) * bell(0.44 * reach);
        var channel: f32 = bell(36.0 * (abs(pos.x) - 0.68));
        surface += (pigment(-0.389) + vec3f(0.17)) * channel * (1.0 - material) * (0.46 + 0.54 * lamp);
        var vault: vec2f = vec2f(pos.x, cell(pos.z - 0.5));
        // The moving caustic is inset in the ribs and follows the arch.
        var curve: f32 = length(vec2f(0.86 * pos.x, max(0.0, pos.y - 0.438)));
        var rib: f32 = bell(94.0 * (curve - 0.759)) * smoothstep(0.59, 0.73, pos.y);
        rib *= 1.0 - smoothstep(0.066, 0.094, abs(cell(pos.z)));
        var chase: f32 = ridge(cos(6.8 * pos.x + TAU * pos.z - 3.0 * t));
        var dome: f32 = smoothstep(0.717, 1.25, pos.y) * (1.0 - material);
        var stars: f32 = ridge(cos(39.0 * pos.x + 1.29 * sin(TAU * pos.z * 4.0)));
        var grout: f32 = bell(39.0 * (length(vault) - 0.29));
        var galleryShadow: f32 = smoothstep(0.67, 1.4, abs(pos.x));
        surface *= 0.89 - 0.22 * galleryShadow;
        surface += pigment(-0.389) * (0.36 * stars + 0.69 * grout) * dome;
        surface += (pigment(-0.41) + vec3f(0.65)) * rib * (0.63 + 1.86 * chase + mid);
        surface += (pigment(-0.391) + vec3f(0.38)) * (1.0 - material) * bell(8.7 * (length(vault) - 0.29)) * dome * (0.38 + 0.48 * lamp);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    var dustTint: vec3f = (pigment(-0.41) + vec3f(0.42)) * (0.68 + 1.46 * treble);
    for (var j: i32 = 0; j < 5; j++) {
        var planeZ: f32 = floor(origin.z) + 1.0 + f32(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        var depth: f32 = planeZ - origin.z;
        var layerIndex: f32 = floor(fract((planeZ + 0.25) / 22.0) * 22.0);
        var depthGate: f32 = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        var cloud: vec2f = origin.xy + (depth / rd.z) * rd.xy;
        var wind: vec2f = vec2f(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        var dustGrid: vec2f = cloud / 0.208 + 0.23 * wind;
        var tile: vec3f = vec3f(floor(dustGrid), layerIndex);
        var seed: vec3f = fract(tile * vec3f(0.173, 0.291, 0.443) + vec3f(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3f(7.15, 5.93, 12.4)));
        var speck: vec2f = (fract(dustGrid) - vec2f(0.18) - 0.64 * seed.xy) * 0.208;
        var dustRadius: f32 = 0.0036 * (0.53 + 0.92 * seed.z);
        var spread: f32 = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        var focus: f32 = dustRadius / (dustRadius + spread);
        var dist: f32 = (length(speck * vec2f(1.0, 0.46))) / (dustRadius + spread);
        var mote: f32 = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.45, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
