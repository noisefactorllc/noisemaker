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

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
vec2 rigLayerUV(vec2 film, float lens, float depth) {
    vec3 right = vec3(1.0, 0.0, 0.0);
    vec3 up = vec3(0.0, 1.0, 0.0);
    vec3 ahead = vec3(0.0, 0.0, -1.0);
    vec3 eye = rigOrigin(vec3(0.0), right, up, ahead, 5.0);
    vec3 ray = rigDirection(vec3(film * rigFov(), -lens), right, up, ahead);
    float slope = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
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

// Map each sextant to its nearest beam by reflecting about a thirty-degree plane.
vec2 fold(vec2 v) {
    vec2 u = abs(v);
    if (u.y <= u.x * 0.57735026919) { return u; }
    return vec2(0.5 * u.x + 0.86602540378 * u.y, abs(0.5 * u.y - 0.86602540378 * u.x));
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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.24 * 0.34 - (0.44 + 0.16 * cos(t))), point.z);
    // Use the untwisted radius for the shaft and the inlay.
    float shaftRadius = length(q.yz);
    q = vec3(q.x, rot(q.yz, 0.21 * sin(t) + 0.55 * sin(3.0 * q.x - 2.0 * t)));
    vec2 v = fold(q.yz);
    float lift = 0.56 + 0.17 * 0.18 + 0.19 * cos(q.x * 4.0 - 3.0 * t + 0.92 * cos(t + q.x * 2.11));
    float beam = box(v - vec2(lift, 0.0), vec2(0.11, 0.135));
    float d = max(max(beam, abs(q.x) - 1.09), 0.049 - abs(cell(q.x * 2.0)) * 0.5) - 0.032;
    d = min(d * 0.58, max(shaftRadius - 0.157, abs(q.x) - 1.16));
    float stripe = q.x + shaftRadius;
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

float densityAt(vec2 p) {
    vec2 a = floor(p);
    vec2 uv = fract(p);
    vec2 u = uv * uv * (vec2(3.0) - 2.0 * uv);
    float b = mix(seedAt(a), seedAt(a + vec2(1.0, 0.0)), u.x);
    float c = mix(seedAt(a + vec2(0.0, 1.0)), seedAt(a + vec2(1.0)), u.x);
    return mix(b, c, u.y);
}

float vaporAt(vec2 p) {
    vec2 q = p;
    float density = 0.0;
    float scale = 0.53;
    for (int j = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
vec3 pinlights(vec2 uv, float scale, float t, float tint, float defocus) {
    vec2 q = uv * scale;
    vec2 id = floor(q);
    float depth = seedAt(id);
    float orbit = TAU * seedAt(id + vec2(11.0, 27.0));
    vec2 center = vec2(0.17) + 0.66 * vec2(seedAt(id + vec2(97.0, 0.0)), seedAt(id - vec2(23.0, 79.0)));
    vec2 wind = vec2(cos(orbit + t), sin(orbit + 2.0 * t));
    vec2 delta = fract(q) - center - 0.076 * wind;
    float d = length(delta);
    float dotSize = 0.013 + 0.012 * depth;
    float aperture = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    float normalized = d / aperture;
    float transmission = dotSize / aperture;
    float glint = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    float brightness = 8.0 * depth * depth * depth * glint * transmission * transmission;
    float light = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    float rays = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3(0.32)) * light * brightness;
}

// The city obscures the distant terrain. Only the sunset and haze reach its skyline.
vec3 basin(vec2 uv, float t, float tint, float horizon) {
    float path = 0.67 * sin(t + 5.85) + 0.14 * cos(2.0 * t);
    vec2 sky = vec2(uv.x + 0.14 * path, uv.y - horizon);
    vec2 airUV = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2(0.14 * path, -horizon); }
    vec2 lamp = airUV - vec2(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    float ray = length(lamp);
    float wisps = vaporAt(airUV * vec2(1.81, 8.14) + vec2(0.32 * cos(t - 1.27 * airUV.y), 0.24 * sin(2.0 * t + 1.93 * airUV.x)));
    float sun = 1.0 - smoothstep(0.146, 0.155, ray);
    vec3 glowColor = pigment(tint + 0.33) + vec3(0.23, 0.12, 0.09);
    vec3 air = pigment(tint) * (0.028 + 0.52 * bell(2.76 * airUV.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(airUV, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, airUV.y);
    return air;
}

// Tilt the pinion axis and intersect the front and back tooth profiles.
vec3 cog(vec3 sky, vec2 uv, float t, float tint, float sides) {
    float tilt = 0.51 + 0.375 * sin(t + 0.38);
    float yaw = 0.21 * sin(2.0 * t) + t;
    float inv = 1.0 / max(0.41, cos(tilt) + uv.x * 0.19 * sin(tilt));
    vec2 atFront = vec2(uv.x, uv.y * cos(tilt)) * inv;
    vec2 gear = rot(atFront, yaw);
    float r = length(gear);
    if (abs(r - 1.0) > 0.49) { return sky; }
    vec2 atRear = atFront * 1.055 + vec2(0.148 * sin(tilt) * inv, 0.0);
    vec2 rear = rot(atRear, yaw);
    float backR = length(rear);
    float backU = abs(fract(atan(rear.y, rear.x + 0.000001) * sides / TAU + 0.5) - 0.5);
    float backD = min(max(abs(backR - 1.0) - 0.116, (backU - 0.41) * TAU / sides), abs(backR - 0.928) - 0.023);
    float a = atan(gear.y, gear.x + 0.000001);
    float u = abs(fract(a * sides / TAU + 0.5) - 0.5);
    float d = max(abs(r - 1.0) - 0.116, (u - 0.41) * TAU / sides);
    d = min(d, abs(r - 0.928) - 0.023);
    float ridgeLine = 0.43 * bell(105.0 * d) + 0.54 * bell(155.0 * (d + 0.026));
    float lamp = bell(53.0 * length(vec2(0.36 * u, r - 1.042)));
    float shine = ridge(cos(3.0 * a - 5.0 * t));
    float key = smoothstep(-0.45, 0.53, gear.y + 0.413 * gear.x);
    vec3 plate = pigment(tint - 0.084) * (0.027 + 0.073 * key + 0.21 * shine);
    plate += pigment(tint + 0.05) * (0.11 + 1.73 * key) * ridgeLine;
    float axial = abs(r - 1.0) - 0.116;
    float band = abs(backR - 1.0) - 0.116;
    float castD = min(backD, max(max(min(r,backR) - 1.06, 0.904 - max(r,backR)), min(axial,band)));
    float glint = bell(13.0 * (atRear.y - 0.53)) + 0.6 * bell(12.0 * (atFront.y + 0.53));
    vec3 edge = pigment(tint - 0.031) * (0.102 + 0.21 * key + 1.39 * glint) * (0.73 + 0.24 * cos(161.0 * backR));
    vec3 result = mix(sky, edge, 1.0 - smoothstep(-0.008, 0.004, castD));
    result = mix(result, plate, 1.0 - smoothstep(-0.008, 0.004, d));
    result += (pigment(tint + 0.092) + vec3(0.34)) * (0.27 + 2.63 * shine) * lamp;
    result += pigment(tint) * 0.44 * bell((r - 0.834) * 119.0);
    return result;
}

// Intersect three rows of box towers. Each street has its own facade depth.
vec3 district(vec3 sky, vec2 view, float t, float tint, float columns, float size) {
    vec3 scene = sky;
    float truck = 0.187 * sin(t) + 0.041 * cos(2.0 * t);
    vec3 cityOrigin = vec3(truck, 0.0, 0.0);
    vec3 cityRay = vec3(view.x, view.y + 0.481, 1.0);
    if (rigChanged()) {
        cityOrigin = rigOrigin(cityOrigin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 0.75);
        cityRay = rigDirection(normalize(vec3(cityRay.xy * rigFov(), cityRay.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        if (cityRay.z < 0.001) { return sky; }
        cityRay /= cityRay.z;
    }
    for (int k = 0; k < 3; k++) {
        float row = float(k);
        float depth = 1.0 - 0.269 * row;
        float scale = columns * depth / (1.0 + row * 0.37);
        float longitude = (view.x * depth + truck) * scale + 17.2 * row;
        if (rigChanged()) {
            if (depth <= cityOrigin.z) { continue; }
            longitude = (cityOrigin.x + cityRay.x * (depth - cityOrigin.z)) * scale + 17.2 * row;
        }
        float id = floor(longitude);
        float u = longitude - id - 0.5;
        float r = seedAt(vec2(id, row + 37.0));
        float q = seedAt(vec2(id, row + 65.0));
        float h = size * (0.13 + r * r) * (0.45 + 0.77 * smoothstep(0.55, 1.5, abs((id + 0.5 - 17.2 * row) / scale)));
        float slope = view.x * 0.76;
        if (rigChanged()) { slope = cityRay.x * 0.76; }
        float side = 0.254 + 0.076 * q;
        float reach = (0.088 + 0.051 * q) / (1.0 + abs(slope));
        float depthIn = clamp((abs(u) - side) / max(0.003, -slope * sign(u)), 0.0, reach);
        float hitX = u + slope * depthIn;
        float hitY = (view.y + 0.481) * (depth + 0.76 * depthIn / scale) - 0.481 + 0.04 * q;
        if (rigChanged()) { hitY = cityOrigin.y + cityRay.y * (depth - cityOrigin.z + 0.76 * depthIn / scale) - 0.481 + 0.04 * q; }
        float edge = max(hitY - h, (abs(hitX) - side) / scale);
        float roof = max(hitY - h - 0.046 - 0.034 * q, (abs(hitX) - side * 0.61) / scale);
        float mast = max(hitY - h - 0.131 * r, (abs(hitX + 0.047) - 0.039) / scale);
        float wall = min(edge, min(roof, mast));
        float facing = step(side, abs(u)) * step(0.0, -u * slope);
        float faceU = mix(hitX, depthIn * 2.9, facing);
        vec2 cells = vec2(faceU * 5.6 + id * 7.0, hitY * 26.0);
        vec2 slots = abs(fract(cells) - vec2(0.5));
        float lit = smoothstep(0.43, 0.88, seedAt(floor(cells))) * (1.0 - smoothstep(0.171, 0.44, max(slots.x, slots.y)));
        vec3 normal = vec3(sign(u) * facing, 0.0, facing - 1.0);
        float rake = max(0.0, dot(normal, normalize(vec3(0.81, 0.261, -0.27))));
        vec3 stone = pigment(tint - 0.11) * (0.061 + 0.56 * rake * q + 0.13 * bell(11.0 * (abs(hitX) - side))) * (1.0 - 0.27 * row);
        stone += pigment(tint + 0.096) * (0.39 + 0.81 * r) * lit;
        float cover = 1.0 - smoothstep(-0.0027, 0.0027, wall);
        float flank = smoothstep(0.0, 0.026, reach - depthIn) * step(0.0, -u * slope);
        cover = max(cover, flank * (1.0 - smoothstep(-0.0027, 0.0027, hitY - h)));
        scene = mix(scene, stone + sky * (0.32 - 0.134 * row), cover);
        scene += pigment(tint + 0.11) * bell(113.0 * (hitY - h)) * cover * (0.57 + 0.16);
    }
    return scene;
}

// Fractures in the obsidian pavement catch glancing light from above.
vec3 tessellate(vec3 sky, vec2 uv, float t, float tint, float lamp) {
    if (uv.y >= 0.0) { return sky; }
    float z = 1.0 / (max(-uv.y, 0.0) + 0.17);
    vec2 p = vec2(uv.x * z + 0.61 * sin(t), 1.52 * z + 0.45 * cos(2.0 * t));
    vec2 id = floor(p);
    float v = seedAt(id);
    vec2 gap = fract(p) - vec2(0.5);
    float cut = abs(gap.y - (v * 1.36 - 0.68) * gap.x - 0.17 * v);
    float d = min(0.5 - max(abs(gap.x), abs(gap.y)), cut);
    float aa = max(0.013, 1.32 * z * z / (resolution.y * zoom));
    float groove = bell(d / aa) * min(1.0, 0.037 / aa);
    float spec = bell(4.3 * (uv.x - lamp + 0.28 * (v - 0.5)));
    float wave = ridge(cos(3.56 * length(p) - 5.0 * t));
    float shine = 0.04 + 0.47 * spec + 0.37 * wave;
    vec3 glass = pigment(tint - 0.162 + 0.12 * v) * (0.035 + 0.4 * spec + 0.18 * v * v);
    glass += pigment(tint) * (0.28 + 2.01 * shine) * groove;
    glass += (vec3(0.18) + pigment(tint + 0.09)) * shine * bell(47.0 * (d - 0.056));
    return mix(sky, glass, smoothstep(0.0, 0.127, -uv.y));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * -1.14;
    p = (p - vec2(0.0, 0.052)) * 1.33;

    // Orbit the axle so each row of prisms can occlude the next.
    float yaw = 0.39 * sin(t);
    vec3 view = normalize(vec3(p, -2.86));
    vec2 direction = rot(view.xz, yaw);
    vec3 ray = vec3(direction.x, view.y, direction.y);
    vec3 origin = vec3(-sin(yaw), 0.0, cos(yaw)) * 3.55;
    if (rigChanged()) {
        vec3 cameraRight = vec3(cos(yaw), 0.0, sin(yaw));
        vec3 cameraUp = vec3(0.0, 1.0, 0.0);
        vec3 cameraForward = -normalize(origin);
        origin = rigOrigin(origin, cameraRight, cameraUp, cameraForward, 3.55);
        ray = rigDirection(normalize(ray * rigFov() + cameraForward * dot(ray, cameraForward) * (1.0 - rigFov())), cameraRight, cameraUp, cameraForward);
    }
    float aim = -dot(origin, ray);
    float entry = aim * aim + 1.63 * 1.63 - dot(origin, origin);
    float radiusAlongRay = sqrt(max(0.0, entry));
    float travel = aim - radiusAlongRay;
    if (rigChanged()) { travel = max(0.001, travel); }
    float farSide = aim + radiusAlongRay;
    float cone = 1.0 / (2.86 * zoom * resolution.y);
    if (rigChanged()) {
        cone *= rigFov();
    }
    float closest = 1.0;
    float gapPixels = 1.55;
    float surfaceTravel = travel;
    vec2 surfaceHit = vec2(1.0);
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0 || travel > farSide) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        // A grazing ray can enter the antialiasing band and leave it again.
        // Keep the field and depth of the same sample in screen space.
        float separation = hit.x / max(0.0005, cone * travel);
        if (separation < gapPixels) {
            gapPixels = separation;
            surfaceTravel = travel;
            surfaceHit = hit;
        }
        if (hit.x < max(0.00045, 0.56 * cone * travel)) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // The opaque part of a hit replaces the environment completely.
    if (coverage < 1.0) {
        col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0) * smoothstep(0.0, 0.16, entry);
        col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
        vec2 track = rot(p, (0.44 + 0.16 * cos(t)));
        float rail = cell(track.y * 3.5 + 0.31 * sin(4.0 * track.x - 2.0 * t));
        float flash = ridge(cos(4.0 * track.x - 6.0 * t));
        col += pigment(0.38) * (0.04 + 0.34 * flash) * bell(7.0 * rail) * bell(1.5 * track.y);
        col += pigment(0.05) * (0.13 + 0.62 * flash) * bell(4.0 * track.y);
        col = 0.52 * col + 0.79 * basin(windowUV, t, 0.08, -0.51);
        vec2 dock = vista + vec2(0.11 * sin(t), 0.64);
        col += pigment(0.46) * 0.69 * bell(1.87 * (dock.y - 0.18));
        col = district(col, dock, t, 0.45, 9.63, 1.35);
        col = tessellate(col, dock, t, 0.48, 0.15);
        vec2 cradle = vec2(abs(dock.x) - 0.861, dock.y - 0.372);
        float strut = max(abs(cradle.x - cradle.y * 0.37) - 0.091, abs(cradle.y + 0.19) - 0.43);
        float tubeX = (cradle.x - cradle.y * 0.37) / 0.091;
        float tubeZ = sqrt(max(0.0,1.0 - tubeX * tubeX));
        vec3 nickel = pigment(0.41) * (0.064 + 0.28 * tubeZ + 1.19 * bell(9.7 * (tubeX + 0.53 * tubeZ)));
        col = mix(col, nickel, 1.0 - smoothstep(-0.003, 0.003, strut));
        col = cog(col, 2.21 * cradle, t, 0.41, 21.0);
        float spindle = max(abs(cradle.y) - 0.076, cradle.x - 0.023);
        float pinion = length(cradle);
        float shaft = sqrt(max(0.0,0.005776 - cradle.y * cradle.y));
        float spiral = cos(144.0 * cradle.x + 3.0 * atan(cradle.y,shaft + 0.0001) + t * 6.0);
        vec3 pipe = pigment(0.43) * (0.048 + 4.37 * shaft + 1.18 * bell(154.0 * (cradle.y - shaft * 0.67))) * (0.77 + 0.22 * spiral);
        col = mix(col, pipe, 1.0 - smoothstep(-0.003, 0.003, spindle));
        vec3 hub = vec3(cradle, sqrt(max(0.0,0.0121 - pinion * pinion))) / 0.11;
        col = mix(col, pigment(0.49) * (0.078 + 2.57 * ridge(dot(hub,vec3(-0.38,0.58,0.706))) + 0.24 * hub.z), 1.0 - smoothstep(0.101, 0.114, pinion));
        col += pigment(-0.093) * 1.2 * bell(96.0 * (pinion - 0.14));
    }
    vec3 haze = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        // Pair opposite signs before scaling the tetrahedral gradient.
        float sample0 = field(pos + e.xyy, t).x;
        float sample1 = field(pos + e.yyx, t).x;
        float sample2 = field(pos + e.yxy, t).x;
        float sample3 = field(pos + e.xxx, t).x;
        vec3 grad = e.x * vec3(
            (sample3 - sample1) + (sample0 - sample2),
            (sample3 - sample0) + (sample2 - sample1),
            (sample3 - sample2) + (sample1 - sample0));
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.z - v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 2.0 - 4.0 * t / TAU);
        float line = bell(cut / (0.038 + 0.048 * 0.16 + pixel * 3.0));
        float shade = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.19 * hit.y + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.39 + 0.1 * s) * (1.7 * rim * rim + (1.06 + 0.16) * line);
        col += vec3(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        col += pigment(0.2) * (0.32 + 0.73 * 0.16) * ridge(cos(11.0 * hit.y - 3.0 * t));
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        float seamLight = cos(24.0 * pos.x + 11.0 * pos.z - t * 4.0);
        col += pigment(0.48) * (0.15 + 1.31 * rim) * ridge(seamLight) * smoothstep(0.02, 0.62, -v.y);
        col = mix(haze, col * 0.72, coverage);
    }

    col = cog(col, (vista + vec2(-1.54, 1.34)) * 1.33, -t, 0.42, 30.0);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / -1.14, windowUV.y), 2.86, 2.9) * vec2(-1.14, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / -1.14, windowUV.y), 2.86, 4.35) * vec2(-1.14, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
