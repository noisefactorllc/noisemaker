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

vec2 rot(vec2 v, float a) {
    return cos(a) * v + sin(a) * vec2(-v.y, v.x);
}

float cell(float x) {
    return fract(x + 0.5) - 0.5;
}

float box(vec2 v, vec2 extent) {
    vec2 q = abs(v) - extent;
    return length(max(q, vec2(0.0))) + min(max(q.x, q.y), 0.0);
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
    float z = TAU * atPoint.z / 16.0;
    float turn = 0.17 * sin(z) + 0.31 * sin(3.0 * z - 2.0 * t) + 0.36 * 0.24;
    vec2 shift = vec2(0.21 * cos(2.0 * z), 0.126 * sin(z));
    vec2 v = abs(rot(atPoint.xy - shift, turn));
    float hole = -box(v, vec2(0.784 + 0.124 * sin(2.0 * t - 4.0 * z), 0.462 + 0.083 * cos(t + 5.0 * z))) + 0.117;
    float arcade = -box(v - vec2(1.294, 0.0), vec2(0.087, 0.493)) + 0.077;
    float skylight = -box(v - vec2(0.42, 0.922), vec2(0.245, 0.087)) + 0.063;
    float opening = max(hole, max(arcade, skylight));
    float plane = abs(cell(atPoint.z)) - 0.072 - 0.044 * 0.18;
    float plate = max(opening, plane);
    float d = min(plate, 1.75 - max(v.x, v.y)) - 0.021;
    // The floating panels ride on continuous shafts with cast circular bearing plates.
    vec2 mount = v - vec2(0.99, 0.709);
    float radius = length(mount);
    float rail = radius - 0.067;
    float bearing = max(radius - 0.147, abs(cell(atPoint.z)) - 0.186);
    float cable = length(v - vec2(0.173, 0.751)) - 0.027;
    d = min(d, min(cable, min(rail, bearing - 0.008)));
    float mark = v.x + v.y * 0.63;
    return vec3(d, mark, opening);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 lean = vec2(0.082 * sin(3.0 * t), 0.067 + 0.076 * cos(2.0 * t));
    vec3 origin = vec3(lean, (16.0 * t + 1.4 * sin(3.0 * t)) / TAU);
    vec2 view = rot(p, 0.21 + 0.08 * cos(2.0 * t)) - 0.96 * lean;
    vec3 rd = normalize(vec3(view, 1.27));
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
        float stride = max(0.34 * pixel, hit.x * 0.54);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.276 * travel);
    col = pigment(-0.18) * (0.032 + haze * 0.45 * glow);
    col += (pigment(-0.43) + vec3(0.07)) * (1.0 - fog) * 0.69 * bell(5.5 * length(view));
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
        float width = 0.009 + 0.008 * 0.16;
        float span = width + pixel / max(facing, 0.28);
        float trim = bell((material + 0.06) / span) * width / span;
        float echo = bell((material + 0.125) / span) * width / span;
        float crest = 0.5 + 0.5 * cos(TAU * pos.z / 4.0);
        float bevel = smoothstep(-0.043, 0.014, material);
        float bars = ridge(cos(39.0 * mark));
        float stripe = ridge(cos(5.6 * mark + t - TAU * pos.z / 4.0));
        float brush = bell(18.0 * (reflection.x + 0.35 * reflection.y));
        vec3 surface = mix(pigment(-0.237), pigment(0.036), crest) * (0.1 + 0.57 * diffuse + 0.47 * sheen);
        surface += pigment(-0.45) * (0.17 * bars + 1.4 * brush) * (0.35 + rim);
        surface += (pigment(0.176) + vec3(0.38)) * (0.68 * bevel + 1.29 * trim + 0.37 * echo) * (0.51 + 0.84 * stripe);
        surface += vec3(0.72 * specular + bevel * 0.56 * sheen);
        surface += pigment(-0.434) * (0.78 + 1.63 * 0.16) * bevel * bars;

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.y + 0.32 * reflection.z + 0.22;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(21.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.147) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        vec2 panel = 7.0 * vec2(pos.x + 0.18 * sin(TAU * pos.z), pos.y);
        vec2 tile = abs(fract(panel) - vec2(0.5));
        float lamp = step(0.78, fract(dot(floor(panel), vec2(0.29, 0.37))));
        float slot = bell(tile.y * 16.0) * (1.0 - smoothstep(0.13, 0.32, tile.x));
        float panelGate = 1.0 - smoothstep(0.007, 0.019, bevelWidth);
        float seams = smoothstep(0.32, 0.49, max(tile.x, tile.y));
        surface *= 1.0 - panelGate * (0.41 * seams + 0.19 * lamp);
        surface += (pigment(0.16) + vec3(0.59)) * slot * lamp * panelGate;
        float phaseZ = TAU * pos.z / 16.0;
        vec2 axisXY = pos.xy - vec2(0.21 * cos(2.0 * phaseZ), 0.126 * sin(phaseZ));
        vec2 plane = abs(rot(axisXY, 0.17 * sin(phaseZ) + 0.31 * sin(3.0 * phaseZ - 2.0 * t) + 0.36 * 0.24));
        float hub = length(plane - vec2(0.99, 0.709));
        float nut = 1.0 - smoothstep(0.145, 0.171, hub);
        float bearing = bell(97.0 * (hub - 0.116));
        float railLight = bell(126.0 * (length(plane - vec2(0.173, 0.751)) - 0.027));
        float fastener = ridge(cos(27.0 * plane.x + 18.0 * plane.y));
        float sweep = ridge(cos(TAU * pos.z / 4.0 + 2.0 * t));
        surface *= 0.66 - 0.37 * nut;
        surface += (pigment(0.194) + vec3(0.39)) * (0.59 * nut * fastener + 0.91 * bearing);
        surface += pigment(-0.417) * (0.34 + 1.66 * sweep) * railLight;
        surface += vec3(0.42) * (bearing + nut * rim);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(0.163) + vec3(0.42)) * (0.68 + 1.46 * 0.16);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.219 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.219;
        float dustRadius = 0.0045 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (max(abs(speck.x), abs(speck.y))) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.58, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
