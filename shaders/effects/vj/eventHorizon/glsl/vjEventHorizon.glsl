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

// Return the conservative step and the surface coordinate used by the moving inlay.
vec2 field(vec3 point, float t) {
    vec3 q = vec3(rot(point.xy, 0.41 * sin(2.0 * t) + 0.24 * 0.48), point.z);
    q = vec3(q.x, rot(q.yz, 1.04 * cos(2.0 * t) + 0.42));
    q.z -= 0.146 * cos(3.0 * angleOf(q.xy) - 4.0 * t + 0.87 * sin(t - 2.43 * length(q.xy)));
    float tube = length(vec2(length(q.xy) - 0.78, q.z * 1.8)) - 0.13 - 0.18 * 0.12;
    float cut = 0.11 + 0.077 * sin(3.0 * t - 2.11 * q.y) - abs(q.x + q.y * 0.4);
    float d = min(max(tube * 0.48, cut), length(point) - 0.417);
    float stripe = 2.0 * q.z + length(q.xy) + 3.0 * angleOf(q.xy) / TAU;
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

// Fold a glowing dust lane back into shadow before adding the nearer stars.
vec3 nebula(vec2 uv, float t, float tint, vec2 starUV) {
    vec2 lane = rot(uv, 0.52) + vec2(0.11 * sin(t - 1.73 * uv.y), 0.06);
    float folds = vaporAt(lane * vec2(1.6, 2.7) + vec2(cos(2.0 * t - 1.71 * lane.y), sin(t + 1.13 * lane.x)) * 0.47);
    float strand = lane.y + 1.31 * (folds - 0.48) - 0.21 * sin(2.5 * lane.x + t);
    float gas = vaporAt(lane * vec2(4.7, 8.1) + vec2(3.0 * folds, strand));
    float rim = bell(8.1 * strand) * smoothstep(0.27, 0.83, gas);
    vec3 light = pigment(tint + 0.27 * folds) * (0.093 + 1.38 * rim) * gas;
    light += pigment(tint - 0.28) * bell(14.0 * (strand + 0.12)) * (0.18 + gas * gas);
    light += pinlights(lane, 27.0, t, tint, 0.0) * (0.81 - 0.6 * gas);
    light *= 0.16 + 0.84 * smoothstep(0.18, 0.55, gas);
    light += pinlights(starUV + vec2(0.34, 0.0), 8.0, t, tint + 0.31, 0.007);
    return light;
}

// Oblique light exposes only a sliver of the marbled satellite.
vec3 satellite(vec3 sky, vec2 uv, float t, float tint) {
    float r = length(uv);
    float z = sqrt(max(0.0, 1.0 - r * r));
    vec3 n = vec3(uv, z);
    float sun = dot(n, vec3(-0.77, 0.53, -0.27));
    float light = smoothstep(-0.11, 0.74, sun);
    float lat = uv.y + 0.28 * uv.x + 0.059 * cos(4.75 * uv.x + 6.28 * z + t);
    float grain = 0.5 + 0.5 * cos(24.0 * lat + 2.5 * sin(11.0 * lat + sin(1.7 * uv.x + t)));
    vec3 rock = pigment(tint - 0.11 + 0.18 * grain) * (0.021 + light * (0.37 + 0.64 * grain));
    float air = bell(18.0 * (r - 1.0)) + 0.37 * bell(5.1 * (r - 1.0));
    float glare = 0.14 + 1.82 * smoothstep(-0.6, 1.0, sun);
    return mix(sky, rock, 1.0 - smoothstep(0.984, 1.006, r)) + pigment(tint + 0.086) * air * glare;
}




void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    p = (p - vec2(0.37 * sin(t), 0.11 * sin(2.0 * t))) * (1.12 + 0.113 * cos(2.0 * t));

    vec3 ray = normalize(vec3(p, -2.96));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float travel = 1.94;
    if (rigChanged()) { travel = max(0.001, length(origin) - 1.61); }
    float cone = 1.0 / (2.96 * zoom * resolution.y);
    float farDepth = 5.5;
    if (rigChanged()) {
        cone *= rigFov();
        farDepth = length(origin) + 1.95;
    }
    float closest = 1.0;
    float gapPixels = 1.55;
    float surfaceTravel = travel;
    vec2 surfaceHit = vec2(1.0);
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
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
        if (hit.x < max(0.00045, 0.56 * cone * travel) || travel > farDepth) { break; }
        travel += hit.x * 0.74;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    col = pigment(0.07) * (0.046 + 0.29 * glow) * bell(closest * 13.0);
    col += pigment(0.22) * (0.037 + 0.045 * glow) * bell(2.2 * (length(p) - 0.74));
    // A bent azimuth and logarithmic radius carry debris through the disk.
    vec2 sky = rot(p, 0.29 * cos(t));
    sky.y *= 1.42 + 0.63 * sin(2.0 * t);
    float ring = length(sky);
    float theta = angleOf(sky);
    float fall = log(max(ring, 0.045)) * 2.1;
    float orbit = theta + 1.62 / (ring + 0.47) + t;
    float clouds = 0.5 + 0.5 * sin(5.0 * orbit + 3.0 * fall + cos(9.0 * theta - t));
    float filaments = ridge(cos(21.0 * orbit + 13.0 * fall + 4.0 * clouds));
    float dust = vaporAt(3.1 * sky + vec2(1.86 * sin(t - sky.y), 2.0 * cos(2.0 * t - 1.37 * sky.x))) * filaments;
    float disk = bell((ring - 0.96) * 2.8) * smoothstep(0.28, 0.66, ring);
    col += pigment(0.57 - 0.13 * clouds) * (0.07 + 0.64 * clouds + 0.42 * filaments) * disk;
    col += pigment(0.04) * (0.16 * filaments + dust * (0.78 + 2.0 * 0.16)) * disk;
    vec2 cloudWindow = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 2.96, 54.0); }
    vec2 starWindow = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 2.96, 11.0); }
    col = 0.79 * col + 1.04 * nebula(rot(cloudWindow, 0.0), t, 0.41, rot(starWindow, 0.0));
    vec2 warped = rot(vista, 0.41 / (0.19 + dot(vista, vista)));
    vec2 eclipse = warped + vec2(1.45 + 0.14 * sin(t), -0.24 + 0.16 * cos(2.0 * t));
    col = satellite(col, eclipse * 1.78, t, 0.11);
    float incline = 1.09 + 0.246 * cos(2.0 * t);
    vec2 disc = vec2(warped.x, warped.y / cos(incline));
    float dustArc = length(disc) - 1.39;
    float orbitA = angleOf(disc) - 2.0 * t;
    vec3 pos3 = vec3(disc.x, warped.y, disc.y * sin(incline));
    float driftZ = pos3.z + 1.4;
    float burn = vaporAt(3.17 * rot(disc, 0.61 * sin(t - 2.61 * length(disc))) + vec2(0.41 * sin(2.0 * t), cos(t)));
    float lane = bell(9.6 * dustArc) * (0.49 + burn);
    col += pigment(0.053 + 0.171 * burn) * lane * (0.51 + 0.22 * driftZ);
    float id = floor(orbitA * 53.0 / TAU + 0.5);
    float size = 0.031 + 0.032 * sin(id * 5.0 * TAU / 53.0);
    float spread = 0.135 * cos(id * 9.0 * TAU / 53.0 + t);
    vec2 st = vec2(0.164 * cell(orbitA * 53.0 / TAU), dustArc - spread) / max(0.019, size);
    float zRock = sqrt(max(0.0, 1.0 - dot(st,st)));
    float hot = max(0.0, dot(vec3(st,zRock),vec3(-0.41,-0.61,0.68)));
    col += (vec3(0.16) + pigment(0.147)) * (0.48 + 2.09 * hot) * zRock;
    vec3 haze = col;
    if (coverage > 0.0) {
        // Resolve the front surface before shading the bevel.
        pos += 0.55 * hit.x * ray;
        hit = field(pos, t);
        vec2 e = vec2(1.0, -1.0) * clamp(1.44 * pixel, 0.0021, 0.012);
        vec3 grad = e.xyy * field(pos + e.xyy, t).x + e.yyx * field(pos + e.yyx, t).x
            + e.yxy * field(pos + e.yxy, t).x + e.xxx * field(pos + e.xxx, t).x;
        vec3 n = grad / max(length(grad), 0.000001);
        vec3 v = reflect(ray, n);
        float rim = 1.0 - clamp(dot(-ray, n), 0.0, 1.0);
        float s = v.x + 0.42 * v.z;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.48 + 0.21 * cos(t), 0.71, 0.67));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(5.5 * (s - 0.44)) + 0.49 * bell(7.0 * (v.y + 0.36));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(hit.y * 2.0 - t / TAU);
        float line = bell(cut / (0.038 + 0.048 * 0.16 + pixel * 3.0));
        float shade = smoothstep(-1.18, 0.66, pos.z);
        col = pigment(0.031 * sin(TAU * hit.y) + 0.061 * s) * (0.27 + 0.83 * diffuse + 1.85 * sheen);
        col += pigment(0.51 + 0.1 * s) * (1.7 * rim * rim + (1.06 + 0.16) * line);
        col += vec3(1.16 * specular * specular + 0.33 * sheen * sheen + 0.31 * line * line);
        if (radius < 0.45) { col = pigment(0.17) * (3.6 * rim * rim * rim + 0.01 * sheen) + vec3(0.47 * ridge(v.y) * diffuse); }
        col *= (0.2 + 0.88 * shade) * (0.32 + 0.9 * contact) * (0.8 + 0.56 * glow);
        if (radius > 0.45) {
            col *= 0.56 + 0.31 * diffuse;
            col += pigment(0.11) * (0.24 + rim) * ridge(cos(hit.y * TAU * 14.0 - 6.0 * t));
        }
        col = mix(haze, col * 0.72, coverage);
    }

    col += pigment(0.08) * bell(124.0 * (ring - 0.87)) * 0.37 * filaments;

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 2.96, 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 2.96, 4.35); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
