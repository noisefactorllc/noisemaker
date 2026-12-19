#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float hue;
uniform float glow;
out vec4 fragColor;
uniform mat4 viewMatrix;
uniform float viewTanHalfFov;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
bool rigChanged() {
    return any(notEqual(viewMatrix[3].xyz, vec3(0.0, 0.0, -5.0))) ||
        any(notEqual(viewMatrix[0].xyz, vec3(1.0, 0.0, 0.0))) ||
        any(notEqual(viewMatrix[1].xyz, vec3(0.0, 1.0, 0.0))) ||
        any(notEqual(viewMatrix[2].xyz, vec3(0.0, 0.0, 1.0))) ||
        viewTanHalfFov != 0.5773502691896258;
}

float rigFov() {
    return viewTanHalfFov / 0.5773502691896258;
}

vec3 rigOrigin(vec3 eye, vec3 right, vec3 up, vec3 ahead, float focusDistance) {
    vec3 offset = -viewMatrix[3].xyz;
    vec3 position = vec3(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    vec3 shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

vec3 rigDirection(vec3 ray, vec3 right, vec3 up, vec3 ahead) {
    vec3 localRay = vec3(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    vec3 worldRay = vec3(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}


const float TAU = 6.28318530718;

float angleOf(vec2 v) {
    return atan(v.y, v.x + 0.000001);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float bell(float x) {
    return 1.0 / (1.0 + x * x);
}

float ridge(float x) {
    float v = max(0.0, x);
    float v2 = v * v;
    return v2 * v2 * v2;
}

vec3 pigment(float tint) {
    vec3 dye = vec3(0.5) + 0.5 * cos(TAU * (vec3(hue + tint) + vec3(0.0, 0.67, 0.33)));
    return dye * dye + vec3(0.016, 0.008, 0.028);
}

// Surface distance, inlay coordinate and material mask.
vec3 field(vec3 atPoint, float t) {
    vec2 v = vec2(abs(atPoint.x) - 1.02, cell(atPoint.z));
    vec2 gallery = vec2(abs(atPoint.x) - 2.37, cell(atPoint.z - 0.5));
    vec2 fluteOrigin = mix(v, gallery, step(dot(gallery, gallery), dot(v, v)));
    float height = abs(atPoint.y);
    float crown = height - 0.86 - 0.14 * 0.18;
    float radius = min(length(v), length(gallery));
    float shaft = radius - 0.167 - 0.035 * height * height;
    float drum = max(radius - 0.286, abs(crown) - 0.064);
    float cornice = max(radius - 0.407, 0.31 - crown);
    float pillar = min(shaft, min(drum, cornice));
    float beam = max(abs(v.y) - 0.134, 1.26 - height);
    // Staggered ribs support a clerestory above the moving rows of columns.
    float arch = length(vec2(atPoint.x * 0.86, max(0.0, atPoint.y - 0.438 - 0.129 * sin(t - TAU * atPoint.z / 11.0)))) - 0.823;
    float archRib = max(abs(arch) - 0.041, abs(v.y) - 0.066);
    beam = min(beam, max(archRib, 0.618 - atPoint.y));
    float floorGap = 1.37 - height;
    float d = min(pillar, min(beam, floorGap)) - 0.023;
    float mark = 14.0 * angleOf(fluteOrigin) / TAU;
    return vec3(d, mark, smoothstep(-0.03, 0.06, min(beam, floorGap) - pillar));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    // Glide off-axis so the rows occlude one another on alternating sides.
    vec2 sway = vec2((0.34 + 0.24 * 0.1) * sin(2.0 * t), 0.12 * cos(3.0 * t) + 0.16);
    vec3 origin = vec3(sway, (22.0 * t + 2.2 * sin(2.0 * t)) / TAU);
    float roll = 0.14 + 0.08 * cos(2.0 * t);
    vec2 view = p * cos(roll) + vec2(-p.y, p.x) * sin(roll) - 0.42 * sway;
    vec3 rd = normalize(vec3(view, 1.23));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    float travel = 0.055;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 67; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.49 * pixel || travel > 11.0) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.83);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.235 * travel);
    float shaftLight = bell(4.8 * view.x) * bell(2.9 * view.y);
    col = pigment(0.087) * (0.043 + 0.48 * haze * glow);
    col += (vec3(0.5) + pigment(-0.016)) * 0.89 * shaftLight * (1.0 - fog);
    col += pigment(0.15) * (1.0 - fog) * bell(5.0 * view.y) * 0.27;
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.56 + 0.31 * sin(t), 0.67, -0.45));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(6.7 * (reflection.y - 0.51));
        float mark = hit.y;
        float material = hit.z;
        float flute = cos(TAU * mark);
        float sharp = ridge(flute) * (1.0 - smoothstep(0.009, 0.043, pixel));
        float cuff = abs(abs(pos.y) - 0.86 - 0.14 * 0.18);
        float gold = bell(41.0 * cuff) + 0.46 * bell(64.0 * (cuff - 0.097));
        float lamp = 0.53 + 0.47 * sin(0.5 * TAU * pos.z - 1.6 * pos.y);
        vec3 sapphire = pigment(0.114) * (0.29 + diffuse + 0.66 * specular);
        sapphire += pigment(-0.035) * ((0.1 + 1.15 * lamp) * (rim + sheen) + (0.27 + 0.16) * sharp);
        sapphire *= 0.82 + 0.22 * flute + 0.23 * specular;
        sapphire += (pigment(-0.4) + vec3(0.19)) * (1.34 + diffuse) * gold;
        float seams = bell(45.0 * cell(pos.z)) + 0.6 * bell(35.0 * cell(1.6 * pos.x));
        float reflectionBand = bell(6.0 * (abs(pos.x) - 1.02)) * bell(5.0 * cell(pos.z));
        vec3 marble = pigment(0.076) * (0.12 + 0.35 * diffuse + 0.68 * seams);
        marble += (vec3(0.3) + pigment(-0.023)) * (0.23 * rim + 1.9 * reflectionBand);
        vec3 surface = mix(marble, sapphire, material) + vec3(0.87 * specular);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.x + 0.23 * reflection.z - 0.157;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(27.0 * reflection.y) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.017) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        // Reflect the row of pillars in the polished pavement.
        float reach = (1.02 - abs(pos.x)) / max(0.082, abs(reflection.x));
        vec2 reflected = pos.yz + reflection.yz * reach;
        float reflectedPillar = 1.0 - smoothstep(0.139, 0.217, abs(cell(reflected.y)));
        float reflectedGold = bell(13.0 * (abs(reflected.x) - 0.86 - 0.14 * 0.18));
        float reflectedLight = 0.56 + 0.44 * cos(TAU * reflected.y * 5.0);
        vec3 imageLight = pigment(0.053) * (0.26 + reflectedLight) + pigment(-0.406) * reflectedGold;
        surface *= 1.0 - 0.32 * smoothstep(1.63, 2.18, abs(pos.x));
        surface += imageLight * reflectedPillar * (1.0 - material) * bell(0.44 * reach);
        float channel = bell(36.0 * (abs(pos.x) - 0.68));
        surface += (pigment(-0.389) + vec3(0.17)) * channel * (1.0 - material) * (0.46 + 0.54 * lamp);
        vec2 vault = vec2(pos.x, cell(pos.z - 0.5));
        // The moving caustic is inset in the ribs and follows the arch.
        float curve = length(vec2(0.86 * pos.x, max(0.0, pos.y - 0.438 - 0.129 * sin(t - TAU * pos.z / 11.0))));
        float rib = bell(94.0 * (curve - 0.759)) * smoothstep(0.59, 0.73, pos.y);
        rib *= 1.0 - smoothstep(0.066, 0.094, abs(cell(pos.z)));
        float chase = ridge(cos(6.8 * pos.x + TAU * pos.z - 3.0 * t));
        float dome = smoothstep(0.717, 1.25, pos.y) * (1.0 - material);
        float stars = ridge(cos(39.0 * pos.x + 1.29 * sin(TAU * pos.z * 4.0)));
        float grout = bell(39.0 * (length(vault) - 0.29));
        float galleryShadow = smoothstep(0.67, 1.4, abs(pos.x));
        surface *= 0.89 - 0.22 * galleryShadow;
        surface += pigment(-0.389) * (0.36 * stars + 0.69 * grout) * dome;
        surface += (pigment(-0.41) + vec3(0.65)) * rib * (0.63 + 1.86 * chase + 0.24);
        surface += (pigment(-0.391) + vec3(0.38)) * (1.0 - material) * bell(8.7 * (length(vault) - 0.29)) * dome * (0.38 + 0.48 * lamp);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(-0.41) + vec3(0.42)) * (0.68 + 1.46 * 0.16);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 22.0) * 22.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.208 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.208;
        float dustRadius = 0.0036 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck * vec2(1.0, 0.46))) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.45, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
