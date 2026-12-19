#version 300 es
precision highp float;
precision highp int;
const bool nmExtendedColor = false;

// Extend the highlight shoulder smoothly above diffuse white.
vec3 nmHighlight(vec3 light) {
    vec3 excess = max(light - vec3(1.0), vec3(0.0));
    return sqrt(vec3(1.0) + excess * (excess / (vec3(1.0) + excess))) - vec3(1.0);
}


uniform vec2 fullResolution;
uniform float time;
uniform float zoom;
uniform float rotation;
uniform float phase;
uniform float motion;
uniform float oxidation;
uniform float buffing;
uniform float detail;
uniform float lighting;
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


const float PI = 3.14159265359;
const float TAU = 6.28318530718;

vec4 peenHash(ivec2 ij) {
    uint bits = uint(ij.x) * 1597334677u + uint(ij.y) * 3812015801u + 374761393u;
    bits = (bits ^ (bits >> 16u)) * 2246822519u;
    bits = (bits ^ (bits >> 13u)) * 3266489917u;
    bits ^= bits >> 16u;
    return vec4(float(bits & 255u), float((bits >> 8u) & 255u), float((bits >> 16u) & 255u), float(bits >> 24u)) / 255.0;
}

// Value noise and its two partial derivatives, for pitted oxide.
vec3 peenGrain(vec2 q) {
    vec2 id = floor(q);
    vec2 f = fract(q);
    vec2 u = f * f * (vec2(3.0) - 2.0 * f);
    vec2 du = 6.0 * f * (vec2(1.0) - f);
    float a = peenHash(ivec2(id)).x;
    float b = peenHash(ivec2(id + vec2(1.0, 0.0))).x;
    float c = peenHash(ivec2(id + vec2(0.0, 1.0))).x;
    float d = peenHash(ivec2(id + vec2(1.0))).x;
    float lo = mix(a, b, u.x);
    float hi = mix(c, d, u.x);
    return vec3(mix(lo, hi, u.y), du.x * mix(b - a, d - c, u.y), du.y * (hi - lo));
}

// Height, slope and impression depth on a flexing sheet. Blend the
// overlapping hammer faces with their derivatives to roll the seams.
vec4 peenedSheet(vec2 q, vec2 wind) {
    vec2 a = q.yx * vec2(1.19, 0.92) + 0.37 * wind;
    vec2 b = q.yx * vec2(2.48, 2.97) + vec2(0.7, 3.5);
    vec2 u = q + 0.135 * sin(a) + 0.038 * sin(b);
    vec2 shear = vec2(0.16065, 0.1242) * cos(a) + vec2(0.09424, 0.11286) * cos(b);
    vec2 origin = floor(u + vec2(0.5));
    vec3 impression = vec3(0.0);
    for (int i = 0; i < 9; i++) {
        vec2 id = origin + vec2(float(i % 3), float(i / 3)) - vec2(1.0);
        vec4 seed = peenHash(ivec2(id)) - vec4(0.5);
        vec2 r = u - id - 0.71 * seed.xy;
        vec2 axes = vec2(0.424) + 0.093 * vec2(seed.w, -seed.w);
        vec2 curve = axes * r + 0.093 * seed.z * r.yx;
        float dent = 0.245 + 0.145 * seed.z - dot(r, curve);
        float h = clamp(0.5 + (dent - impression.x) * 9.0, 0.0, 1.0);
        impression = mix(impression, vec3(dent, -2.0 * curve), h);
        impression.x += (h * (1.0 - h)) / 18.0;
    }
    float rim = (impression.x - 0.065) * 21.0;
    float bevel = 1.0 / (1.0 + rim * rim);
    vec2 slope = impression.yz + shear.yx * impression.zy;
    slope *= -1.0 - 0.63 * rim * bevel * bevel;
    vec2 ax = vec2(0.54, -0.93);
    vec2 ay = vec2(1.19, 0.65);
    float flute = dot(q, ax) + 0.74 * wind.x;
    float hollow = dot(q, ay) + 0.61 * wind.y;
    float z = 0.171 - impression.x + 0.015 * bevel + 0.192 * sin(flute) + 0.106 * cos(hollow);
    slope += 0.192 * cos(flute) * ax - 0.106 * sin(hollow) * ay;
    return vec4(z, slope, impression.x);
}

// Follow the actual height field toward the grazing strip light.
float peenShadow(vec3 hit, vec3 light, vec2 wind) {
    float blocked = 0.0;
    float travel = 0.104;
    for (int i = 0; i < 5; i++) {
        vec3 probe = hit + travel * light;
        float gap = peenedSheet(probe.xy, wind).x - probe.z - 0.012;
        blocked = max(blocked, smoothstep(-0.15, 0.27, gap / travel));
        travel *= 1.94;
    }
    return 1.0 - 0.90 * blocked;
}

// Each shallow cut has its own taper, curvature, and burnished edge.
vec2 peenCut(vec2 q, float pixel) {
    vec2 id = floor(q);
    vec2 f = fract(q) - vec2(0.5);
    vec4 mark = peenHash(ivec2(id));
    float x = f.x;
    float y = f.y - (mark.y - 0.5) * 0.46 - x * (0.48 * (mark.x - 0.5) + (mark.w - 0.5) * x);
    float fade = 1.0 - smoothstep(0.09 + 0.23 * mark.z, 0.497, abs(x));
    float w = 0.013 + mark.w * 0.048;
    float radius = w + pixel;
    float d = y / radius;
    float mask = fade * (w / radius) * (1.0 - smoothstep(0.0, 1.3, abs(d)));
    return vec2(mask, d * mask);
}

// Reflection of an elongated studio strip, widened by the local patina.
float peenStrip(vec3 r, vec3 light, float rough) {
    vec3 tangent = normalize(vec3(-light.y, light.x, 0.0));
    float u = dot(r, tangent);
    float v = dot(r, cross(light, tangent));
    float span = smoothstep(0.08, 0.62, dot(r, light)) * (1.0 - smoothstep(0.56, 0.91, abs(u)));
    float broad = 1.0 / (1.0 + 12.0 * v * v);
    float bar = 1.0 - smoothstep(0.033, 0.113 + 0.175 * rough, abs(v));
    float glint = 1.0 - smoothstep(0.0, 0.038 + 0.06 * rough, abs(v + 0.167));
    return span * (0.27 * broad + (1.0 - 0.82 * rough) * (bar + 0.39 * glint));
}

// Continue the perspective divide smoothly through grazing angles.
float sheetFront(float z, float edge) {
    if (z >= edge) { return z; }
    return 0.5 * edge * (1.0 + 1.0 / (3.0 - 2.0 * z / edge));
}

vec3 sheetRay(vec3 ray, vec3 eye) {
    // Extend along the authored optical axis to keep the same film coordinates.
    float axial = -ray.z / eye.z;
    if (axial >= 0.2) { return ray; }
    return ray - eye * (sheetFront(axial, 0.2) - axial);
}

struct SheetView { vec3 eye; vec3 ray; vec3 ahead; };

SheetView sheetView(vec3 eye, vec3 ray, vec3 up, float distanceToSheet) {
    // The effect's own rotation has already been applied to the film.
    float roll = rotation * PI / 180.0;
    vec3 cameraRight = vec3(cos(roll), sin(roll) * up.yz);
    vec3 cameraUp = vec3(-sin(roll), cos(roll) * up.yz);
    vec3 ahead = -eye / distanceToSheet;
    vec3 movedEye = rigOrigin(eye, cameraRight, cameraUp, ahead, distanceToSheet);
    movedEye.z = sheetFront(movedEye.z, 0.5 * eye.z);
    vec3 filmRay = (ray + eye) * rigFov() - eye;
    vec3 movedRay = sheetRay(rigDirection(filmRay, cameraRight, cameraUp, ahead), eye);
    vec3 forward = rigDirection(ahead, cameraRight, cameraUp, ahead);
    return SheetView(movedEye, movedRay, forward);
}

vec4 scene(vec2 p, float t) {
    vec2 wind = motion * vec2(cos(t), sin(t));
    float scale = 5.71;
    float sn = 0.302 + 0.064 * wind.x;
    float cs = sqrt(1.0 - sn * sn);
    vec3 eye = scale * 1.88 * vec3(0.0, -sn, cs);
    vec3 ray = scale * vec3(p.x, cs * p.y, sn * p.y) - eye;
    vec2 drift = vec2(0.39 * wind.y, 0.24 * wind.x) + vec2(1.72, -2.25);
    float distanceToSheet = scale * 1.88;
    vec3 forward = vec3(0.0, sn, -cs);
    if (rigChanged()) {
        SheetView camera = sheetView(eye, ray, vec3(0.0, cs, sn), distanceToSheet);
        eye = camera.eye;
        ray = camera.ray;
        forward = camera.ahead;
    } else {
        ray = sheetRay(ray, eye);
    }
    vec2 incline = ray.xy / ray.z;
    vec2 origin = drift + eye.xy - incline * eye.z;
    float pixel = scale * eye.z / (-ray.z * fullResolution.y);
    if (rigChanged()) { pixel *= rigFov(); }

    // Intersect the perspective ray with successive tangent planes.
    float z = 0.0;
    for (int i = 0; i < 3; i++) {
        vec4 probe = peenedSheet(origin + incline * z, wind);
        z += (probe.x - z) / max(0.56, 1.0 - dot(probe.yz, incline));
    }
    vec2 q = origin + incline * z;
    vec4 sheet = peenedSheet(q, wind);
    vec3 key = normalize(vec3(-0.93 + 0.21 * wind.y, 0.39 + 0.43 * wind.x, 0.296 + 0.159 * wind.y));
    vec3 fill = normalize(vec3(0.89 + 0.17 * wind.x, 0.09 - 0.67 * wind.y, 0.59 - 0.23 * wind.x));
    float visibility = peenShadow(vec3(q, sheet.x), key, wind);

    // Exposed crowns polish bright. Dark oxide collects in the bowls
    // before the blue and green salts develop across it.
    float sharp = 1.0 - smoothstep(0.01, 0.043, pixel);
    float dust = 1.0 - smoothstep(0.004, 0.014, pixel);
    vec3 bloom = peenGrain(0.68 * q);
    vec3 cloud = peenGrain(1.61 * q + vec2(bloom.x));
    vec3 pits = peenGrain(5.34 * q + vec2(1.13 * cloud.x));
    vec3 grit = peenGrain(21.5 * q);
    vec3 specks = peenGrain(61.3 * q);
    float mottling = 0.43 * bloom.x + 0.25 * cloud.x + 0.19 * pits.x + 0.13 * mix(0.5, grit.x, sharp);
    float stain = mottling + 0.559 * (oxidation - 0.5) + (sheet.w - 0.165) * 0.54 + 0.09 * (specks.x - 0.5) * dust;
    float oxide = smoothstep(0.439, 0.626, stain);
    float salts = smoothstep(0.542, 0.652, stain);
    vec2 brush = vec2(0.92 * q.x - 0.392 * q.y, 0.392 * q.x + 0.92 * q.y);
    brush.y += 0.083 * sin(1.73 * brush.x);
    vec2 scoring = peenCut(brush * vec2(1.21, 7.1), 7.1 * pixel);
    vec2 nicks = peenCut(vec2(2.43 * q.y, 12.9 * q.x), 12.9 * pixel);
    float cuts = scoring.x + 0.75 * nicks.x;
    float finish = 0.26 + 0.95 * detail;
    vec2 textureSlope = 0.031 * pits.yz + sharp * 0.089 * grit.yz + dust * 0.126 * specks.yz;
    vec2 scratches = vec2(0.392, 0.92) * scoring.y + vec2(0.82 * nicks.y, 0.0);
    vec2 slope = sheet.yz + finish * (textureSlope * (0.31 + 1.63 * salts) + 0.96 * scratches);
    vec3 normal = normalize(vec3(-slope, 1.0));
    vec3 view = normalize(-ray);
    vec3 r = reflect(-view, normal);
    float rough = clamp(0.095 + 0.65 * (0.5 - buffing) + 0.51 * oxide + 0.21 * pits.x + 0.24 * cuts + 2.35 * pixel, 0.0, 1.0);
    float warm = peenStrip(r, key, rough) * visibility;
    float cool = peenStrip(r, fill, rough);
    float grazing = 1.0 - clamp(dot(normal, view), 0.0, 1.0);
    float cavity = 1.0 - 0.43 * smoothstep(0.04, 0.303, sheet.w);
    float keyDot = max(0.0, dot(normal, key)) * visibility;
    float fillDot = max(0.0, dot(normal, fill));
    vec3 copper = mix(vec3(0.97, 0.342, 0.109), vec3(0.381, 0.068, 0.037), oxide);
    copper = mix(copper, vec3(0.94, 0.83, 0.71), grazing * grazing * grazing);
    vec3 amber = vec3(1.0, 0.853, 0.715);
    vec3 blue = vec3(0.287, 1.04, 2.18);
    float sky = smoothstep(-0.46, 0.81, r.y - 0.34 * r.x);
    float studio = 0.049 + 0.225 * sky * sky + 0.135 * keyDot + 0.049 * fillDot;
    vec3 metal = copper * studio * cavity;
    vec3 strips = 2.47 * amber * warm + 1.71 * blue * cool;
    metal += mix(copper, vec3(1.0), 0.14) * strips * (0.32 + 1.26 * lighting);
    float grain = sharp * (grit.x - 0.5) + dust * (specks.x - 0.5);
    float blueGreen = smoothstep(0.26, 0.74, 0.41 * cloud.x + 0.59 * pits.x);
    vec3 patina = mix(vec3(0.016, 0.137, 0.142), vec3(0.155, 0.59, 0.409), blueGreen);
    patina *= cavity * (0.36 + 0.85 * keyDot + 0.43 * fillDot);
    patina += 0.029 * strips;
    vec3 color = mix(metal, patina, salts);
    color *= 1.0 + finish * (grain * (0.19 + 0.64 * salts) - 0.42 * cuts);
    color += finish * cuts * vec3(0.23, 0.097, 0.041) * (0.27 + keyDot);
    color = max(vec3(0.0), color);
    vec3 radiance = color;
    color = color * (2.51 * color + vec3(0.03)) / (color * (2.43 * color + vec3(0.59)) + vec3(0.14));
    float depth = 0.45 + 0.184 * ((q.y - drift.y) * sn - sheet.x * cs);
    if (rigChanged()) {
        vec3 hit = vec3(q - drift, sheet.x);
        depth = 0.45 + 0.184 * (dot(hit - eye, forward) - distanceToSheet);
    }
    if (nmExtendedColor) { return vec4(sqrt(max(color, vec3(0.0))) + nmHighlight(radiance), clamp(depth, 0.0, 1.0)); }
    return vec4(sqrt(clamp(color, vec3(0.0), vec3(1.0))), clamp(depth, 0.0, 1.0));
}

vec4 renderAt(vec2 coord) {
    vec2 uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    float theta = rotation * PI / 180.0;
    vec2 p = cos(theta) * uv + sin(theta) * vec2(-uv.y, uv.x);
    float t = TAU * fract(motion == 0.0 ? phase : time + phase);
    return scene(p, t);
}

void main() {
    fragColor = renderAt(gl_FragCoord.xy);
}
