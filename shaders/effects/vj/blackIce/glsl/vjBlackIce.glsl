#version 300 es
precision highp float;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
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
    float z = atPoint.z * TAU;
    float x = atPoint.x;
    float swell = z + 1.71 * smoothstep(-0.22, 0.22, atPoint.y);
    float s = sin(3.2 * x + swell) * cos(2.8 * x - t);
    float wave = 0.101 * sin(5.0 * x - swell) + (0.086 + 0.142 * bass) * s;
    float drift = 0.081 * cos(z / 4.0 + 1.57 * x);
    float detail = sin(11.0 * x + 2.0 * z) * cos(7.7 * x - z);
    float d = (0.635 - abs(atPoint.y - drift) + wave + 0.017 * detail) * 0.331;
    // Pairs of tilted basalt sentinels break the open horizon.
    float dz = cell(atPoint.z / 3.0) * 3.0;
    float ridgeX = abs(x) - 1.52 + atPoint.y * 0.237;
    float taper = max(abs(ridgeX), abs(dz)) + 0.108 * atPoint.y;
    float spur = max(taper - 0.177, atPoint.y - 0.278 + 0.46 * ridgeX);
    float fin = max(max(abs(ridgeX - 0.37) - 0.096, abs(dz - 0.33) - 0.089), atPoint.y + 0.076);
    d = min(d, 0.71 * min(spur, fin));
    float mark = 0.52 * x + 1.19 * wave + 0.22 * cos(swell) + 0.049 * detail;
    return vec3(d, mark, smoothstep(-0.028, 0.171, -wave));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    float run = (12.0 * t + 1.26 * sin(3.0 * t)) / TAU;
    vec2 coast = vec2(0.71 * sin(t), 0.078 * cos(3.0 * t) + 0.079 * sin(2.0 * t));
    vec3 origin = vec3(coast, run);
    vec2 view = rot(p, 0.29 * cos(2.0 * t) + 0.29 * mid) + vec2(0.17 * cos(t), 0.076 * sin(2.0 * t));
    vec3 rd = normalize(vec3(view, 1.37));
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
        float stride = max(0.34 * pixel, hit.x * 0.91);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.222 * travel);
    float outline = view.y - 0.024 * cos(13.0 * view.x + t) - 0.017 * sin(27.0 * view.x + 2.0 * t);
    float sun = 0.49 * sin(2.0 * t);
    float sky = bell(view.y * 18.0);
    float dusk = bell((view.x - sun) * 4.8);
    col = pigment(0.093) * (0.024 + 0.29 * haze * glow);
    col += sky * (1.0 - fog) * (pigment(-0.016) * 0.41 + (pigment(0.49) + vec3(0.34)) * 1.48 * dusk);
    col += (pigment(0.51) + vec3(0.87)) * ridge(sky) * ridge(dusk) * (1.0 - fog);
    col += pigment(0.076) * bell(122.0 * outline) * (1.0 - fog) * 0.46;
    if (travel < 11.0 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.49, 1.34, hit.x / pixel);
        pos += 0.68 * hit.x * rd;
        vec2 e = vec2(1.0, -1.0) * clamp(1.07 * pixel, 0.0019, 0.019);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 normal = grad / max(0.000001, length(grad));
        float contact = clamp(field(pos + normal * 0.118, t).x / 0.089, 0.0, 1.0);
        vec3 key = normalize(vec3(sun, 0.27, 0.91));
        float diffuse = max(0.0, dot(normal, key));
        float facing = clamp(dot(normal, -rd), 0.0, 1.0);
        float rim = (1.0 - facing) * (1.0 - facing);
        vec3 reflection = reflect(rd, normal);
        float specular = ridge(dot(reflection, key));
        float sheen = bell(16.0 * (abs(reflection.y) - 0.346));
        float mark = hit.y;
        float material = hit.z;
        float horizon = bell(9.0 * reflection.y);
        float skyLamp = bell(5.0 * (reflection.x - sun * reflection.z));
        float frost = ridge(cos(23.0 * mark + sin(16.0 * pos.y)));
        float width = 0.008 + 0.011 * treble;
        float span = width + pixel * 1.6 / max(0.16, facing);
        float crack = bell(cell(2.25 * mark - 0.13) / span) * width / span;
        float salt = 0.23 + 0.77 * material;
        vec3 surface = pigment(0.077) * (0.069 + 0.22 * diffuse + 0.37 * rim);
        surface += pigment(-0.034) * (0.11 * frost + 1.48 * crack + 0.41 * sheen) * salt;
        surface += (pigment(0.43) + vec3(0.43)) * (0.26 + 2.72 * skyLamp) * horizon;
        surface += (pigment(0.017) + vec3(0.39)) * (0.19 * rim + 0.89 * specular * specular);
        surface += vec3(0.37, 0.71, 0.9) * (0.16 + 0.84 * frost) * salt * (0.26 + 0.64 * treble);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = abs(reflection.y) - 0.086 + 0.16 * reflection.z;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(27.0 * reflection.x) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(-0.019) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        float lowSun = bell(15.0 * (reflection.x - sun * reflection.z));
        float stria = cos(64.0 * mark + 1.25 * sin(13.0 * pos.x - TAU * pos.z));
        float spray = ridge(stria) * (1.0 - smoothstep(0.007, 0.021, bevelWidth));
        surface += (pigment(0.511) + vec3(0.54)) * lowSun * horizon * (1.43 + 2.57 * spray);
        surface += pigment(-0.053) * spray * (0.078 + 0.83 * crack);
        float dz = cell(pos.z / 3.0) * 3.0;
        float ridgeX = abs(pos.x) - 1.52 + pos.y * 0.237;
        float taper = max(abs(ridgeX), abs(dz)) + 0.108 * pos.y;
        float spur = max(taper - 0.177, pos.y - 0.278 + 0.46 * ridgeX);
        float fin = max(max(abs(ridgeX - 0.37) - 0.096, abs(dz - 0.33) - 0.089), pos.y + 0.076);
        float tower = 1.0 - smoothstep(0.007, 0.036, min(spur, fin));
        float cracks = bell(14.0 * cell(7.12 * pos.y + 0.61 * ridgeX));
        float trim = bell(134.0 * (abs(dz) - 0.143 + 0.108 * pos.y));
        float rib = ridge(cos(79.0 * ridgeX + 31.0 * dz));
        vec3 pillar = pigment(0.099) * (0.031 + 0.18 * diffuse + 0.072 * rib);
        pillar += (pigment(0.461) + vec3(0.26)) * (0.76 * trim + 0.43 * cracks) * (0.36 + rim);
        pillar += pigment(-0.086) * (0.32 * specular + 0.21 * rim);
        surface = mix(surface, pillar, tower);
        float returnZ = dz + 0.23 * reflection.z;
        float returnX = ridgeX + 0.23 * reflection.x;
        float reflectionMask = bell(5.1 * returnX) * bell(4.9 * returnZ);
        surface *= 1.0 - 0.71 * reflectionMask * (1.0 - tower);
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }
    col += (pigment(0.505) + vec3(0.18)) * bell(86.0 * view.y) * bell(1.8 * (view.x - sun)) * (0.16 + 0.45 * glow);

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(0.047) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        float layerIndex = floor(fract((planeZ + 0.25) / 12.0) * 12.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.15 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.15;
        float dustRadius = 0.0038 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck * vec2(0.71, 1.24))) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.38, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
