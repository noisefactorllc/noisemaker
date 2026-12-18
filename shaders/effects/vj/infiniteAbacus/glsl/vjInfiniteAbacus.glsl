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
    vec3 q = vec3(atPoint.xy, atPoint.z + 0.5);
    vec3 local = fract(q) - vec3(0.5);
    vec3 layer = floor(q);
    // The grid advances in quarter turns. The indexed phase keeps all trigonometry uniform.
    float sector = fract(0.25 * (layer.y + layer.z));
    float swing = mix(cos(3.0 * t), sin(3.0 * t), step(0.25, fract(sector * 2.0)));
    swing *= 1.0 - 2.0 * step(0.5, sector);
    float radius = 0.121 + 0.068 * bass + 0.024 * swing;
    float offset = local.x - 0.181 * swing;
    vec3 sq = local * local;
    float yz = sq.y + sq.z;
    float rail = sqrt(min(yz, sq.x + min(sq.y, sq.z))) - 0.014;
    float stopX = abs(local.x) - 0.356;
    float stops = sqrt(yz + stopX * stopX) - 0.031;
    float globe = sqrt(yz + offset * offset) - radius;
    float inset = sqrt(yz) - radius;
    float collar = sqrt(inset * inset + offset * offset) - 0.009;
    float d = min(min(globe, collar), min(rail, stops));
    // Ring rows have an even depth index, so their tilt only changes sign.
    if (fract(0.25 * (layer.z + 2.0 * layer.y)) < 0.125) {
        float tilt = 0.57 * sin(2.0 * t);
        float signY = 1.0 - 2.0 * step(0.5, fract(0.5 * layer.y));
        vec2 hoop = rot(vec2(local.y, local.z * signY), tilt);
        float arc = sqrt(hoop.x * hoop.x + offset * offset) - radius - 0.063;
        d = min(d, sqrt(arc * arc + hoop.y * hoop.y) - 0.012);
    }
    float mark = offset / radius;
    return vec3(d, mark, smoothstep(-0.012, 0.01, rail - min(globe, collar)));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 bob = vec2(0.186 * cos(3.0 * t), 0.21 * sin(2.0 * t));
    vec3 origin = vec3(bob, (16.0 * t + 0.91 * sin(4.0 * t)) / TAU);
    float turn = 0.43 * sin(2.0 * t) + 0.56 * mid + t;
    vec2 view = rot(p, turn) + vec2(0.19 * cos(t), 0.14 * sin(3.0 * t));
    vec3 rd = normalize(vec3(view, 1.24));
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    // The camera is in the clear central cell. Skip the guaranteed empty interval.
    float travel = 0.171;
    float haze = 0.0;
    float pixel = 0.0;
    vec3 pos = vec3(0.0);
    vec3 hit = vec3(1.0);
    for (int i = 0; i < 49; i++) {
        pos = origin + rd * travel;
        pixel = max(0.00078, 1.38 * travel / (resolution.y * zoom));
        hit = field(pos, t);
        if (hit.x < 0.675 * pixel || travel > 8.74) { break; }
        float stride = max(0.34 * pixel, hit.x * 0.998);
        // Haze is integrated over distance, independent of local step density.
        haze += stride * bell(hit.x * 18.0) / (0.41 + travel * 0.42);
        travel += stride;
    }
    float fog = exp(-0.375 * travel) * (1.0 - smoothstep(7.45, 8.74, travel));
    float silk = bell(2.7 * length(view));
    col = pigment(-0.176) * (0.016 + haze * (0.18 + 0.56 * glow) + 0.13 * silk);
    col += pigment(-0.296) * 0.16 * (1.0 - fog) * silk;
    if (travel < 8.74 && hit.x < 1.34 * pixel) {
        float coverage = 1.0 - smoothstep(0.675, 1.34, hit.x / pixel);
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
        float stripe = 0.044 + pixel * 5.0;
        float seam = bell(mark / stripe) * 0.044 / stripe;
        vec3 cage = floor(vec3(pos.xy, pos.z + 0.5));
        float variety = sin(2.1 * cage.x + 3.3 * cage.y + cage.z * TAU / 8.0);
        float tint = mix(-0.307, 0.166, smoothstep(-0.68, 0.38, variety));
        float trim = bell(14.0 * (reflection.y - 0.24 + 0.33 * reflection.x));
        float tracer = ridge(cos(TAU * (pos.x + pos.y + pos.z) - 4.0 * t));
        vec3 metal = pigment(0.19) * (0.31 + 0.54 * diffuse + specular);
        metal += (pigment(-0.33) + vec3(0.4)) * (0.47 + treble) * tracer;
        vec3 jewel = pigment(tint) * (0.44 + 1.35 * diffuse + 0.57 * sheen);
        jewel += pigment(tint - 0.13) * (rim * 1.25 + 0.68 * trim);
        jewel += vec3(0.78 * trim + 1.7 * specular * specular);
        jewel += (pigment(0.25) + vec3(0.46)) * (0.54 + treble) * seam;
        vec3 surface = mix(metal, jewel, material);

        // The reflected strip narrows across the polished face and broadens at grazing incidence.
        float bevelWidth = pixel / max(0.22, facing);
        float spreadLight = 0.014 + bevelWidth * 1.8;
        float stripPos = reflection.x - 0.25 * reflection.y - 0.4;
        float strip = 0.014 * (bell(stripPos / spreadLight) + 0.52 * bell((stripPos - 0.054) / spreadLight)) / spreadLight;
        float louvers = 0.54 + 0.46 * cos(27.5 * reflection.z) * (1.0 - smoothstep(0.006, 0.047, bevelWidth));
        surface += (pigment(0.236) + vec3(0.65)) * strip * (0.47 + 1.62 * rim) * louvers;
        vec2 reflected = pos.xy + reflection.xy * 0.69;
        vec2 wire = abs(vec2(cell(reflected.x - 0.5), cell(reflected.y - 0.5)));
        float web = bell(min(wire.x, wire.y) * 68.0);
        float node = bell(length(wire) * 11.0);
        surface += (pigment(tint + 0.357) + vec3(0.29)) * (0.44 * web + 0.84 * node) * material * (0.27 + rim);
        vec3 shell = pos - cage - vec3(0.5, 0.5, 0.0);
        float longitude = angleOf(shell.yz);
        float numerals = bell(9.7 * cell(14.0 * longitude / TAU));
        float band = bell(13.0 * (abs(mark) - 0.297));
        float stopLight = bell(20.0 * (abs(shell.x) - 0.356));
        float master = 0.5 + 0.5 * cos(TAU * cage.z / 4.0 + TAU * cage.y * 0.5);
        surface *= 0.47 + 0.29 * material + 0.23 * master;
        surface += (pigment(0.243) + vec3(0.38)) * (0.56 + 1.05 * numerals) * band * material;
        surface += pigment(0.166) * 0.43 * stopLight * (1.0 - material);
        surface += pigment(0.183) * master * rim * ridge(cos(3.0 * longitude + 2.0 * t));
        col += coverage * (0.41 + 0.73 * contact) * (0.92 + 0.51 * glow) * fog * surface;
    }

    // Stable world-space motes cross the focal plane and vanish behind the first hit.
    vec3 dustTint = (pigment(0.26) + vec3(0.42)) * (0.68 + 1.46 * treble);
    for (int j = 0; j < 5; j++) {
        float planeZ = floor(origin.z) + 1.0 + float(j);
        if (rigChanged() && rd.z < 0.001) { break; }
        float depth = planeZ - origin.z;
        if (depth >= travel * rd.z) { break; }
        float layerIndex = floor(fract((planeZ + 0.25) / 16.0) * 16.0);
        float depthGate = smoothstep(0.17, 0.49, depth) * (1.0 - smoothstep(3.65, 5.0, depth));
        depthGate *= smoothstep(0.0, 0.15, travel * rd.z - depth);
        vec2 cloud = origin.xy + (depth / rd.z) * rd.xy;
        vec2 wind = vec2(cos(2.0 * t + layerIndex), sin(3.0 * t - layerIndex));
        vec2 dustGrid = cloud / 0.196 + 0.23 * wind;
        vec3 tile = vec3(floor(dustGrid), layerIndex);
        vec3 seed = fract(tile * vec3(0.173, 0.291, 0.443) + vec3(0.371, 0.83, 0.16));
        seed = fract((seed.xxy + seed.yzz) * (seed.zyx + vec3(7.15, 5.93, 12.4)));
        vec2 speck = (fract(dustGrid) - vec2(0.18) - 0.64 * seed.xy) * 0.196;
        float dustRadius = 0.0039 * (0.53 + 0.92 * seed.z);
        float spread = depth / (resolution.y * zoom) + 0.0044 * abs(depth - 1.58);
        if (max(abs(speck.x), abs(speck.y)) >= 1.25 * (dustRadius + spread)) { continue; }
        float focus = dustRadius / (dustRadius + spread);
        float dist = (length(speck)) / (dustRadius + spread);
        float mote = (1.0 - smoothstep(0.45, 1.25, dist)) * focus;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 27.0 * seed.x));
        col += dustTint * depthGate * mote * twinkle * smoothstep(0.68, 0.968, seed.z) * 2.63;
    }
    col *= 0.46 + 0.7 * bell(0.61 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
