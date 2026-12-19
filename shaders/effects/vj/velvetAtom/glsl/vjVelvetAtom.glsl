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
    vec3 q = vec3(rot(point.xy, 0.21 * sin(3.0 * t) + 0.24 * 0.98), point.z);
    q = vec3(q.x, rot(q.yz, 0.51 * sin(t) + 0.21));
    vec3 a = sin(q * 6.0 + vec3(3.0 * t, -2.0 * t, 4.0 * t));
    float tide = 0.088 * cos(3.0 * t + 3.12 * q.z - 1.41 * q.y);
    float core = (length(q) - 0.52 - 0.086 * 0.18 + tide + 0.144 * a.x * a.y * a.z) * 0.54;
    float cage = abs(length(q) - 0.91 - 0.048 * sin(3.0 * t)) - 0.033;
    float shell = max(cage, (abs(a.x + a.y + a.z) - 0.31 - 0.103 * cos(4.0 * t)) * 0.093);
    float d = min(core, shell);
    float stripe = q.x + 0.27 * a.y * a.z + 0.1 * a.x;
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

// Layered glass cells, each with a nucleus and a thin reflected membrane.
vec3 vesicles(vec3 sky, vec2 uv, float t, float tint) {
    vec3 result = sky;
    for (int j = 0; j < 3; j++) {
        float z = float(j);
        vec2 grid = uv * (4.1 - 1.18 * z) + vec2(0.43 * sin(t + z), -(3.0 - z) * t / TAU);
        vec2 id = vec2(floor(grid.x), floor(fract(grid.y / (3.0 - z)) * (3.0 - z) + 0.0001));
        float angle = TAU * seedAt(id + vec2(z, 4.0));
        float growth = seedAt(id + vec2(z, 13.0));
        vec2 drift = vec2(cos(t + angle), sin(2.0 * t + angle));
        vec2 local = fract(grid) - vec2(0.5) + 0.127 * drift;
        float radius = 0.067 + 0.26 * growth * growth;
        float r = length(local) / radius;
        float body = sqrt(max(0.0, 1.0 - r * r));
        float edge = bell((r - 0.92) * 13.0);
        float fleck = bell(5.4 * length(local / radius - vec2(0.31, 0.47)));
        float core = bell(6.7 * length(local / radius - 0.38 * drift));
        float spin = ridge(cos(angle + 2.0 * t));
        float transmission = 1.0 - 0.66 * body;
        vec3 bead = pigment(tint + 0.16 * growth) * (0.43 * edge + 1.87 * core) * (0.23 + spin);
        bead += vec3(0.54 * fleck + 0.23 * edge * fleck);
        result = mix(result, transmission * result + bead, smoothstep(0.26, 0.69, growth) * (1.0 - smoothstep(1.0, 1.107, r)));
    }
    return result;
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    p *= 1.13;

    vec2 drift = vec2(0.26 * sin(2.0 * t), 0.051 * cos(3.0 * t));
    p -= drift;
    float lens = 3.02 + 0.22 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.26;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float travel = aim - sqrt(max(0.0, entry));
    if (rigChanged()) { travel = max(0.001, travel); }
    float cone = 1.0 / (lens * zoom * resolution.y);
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
        if (entry < 0.0) { break; }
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
    // A luminous fluid rolls past the black velvet cage.
    vec2 eddy = rot(p + 0.48 * drift, 0.61 * sin(2.0 * t) + 1.69 * length(p));
    eddy += 0.25 * sin(eddy.yx * 3.28 + vec2(3.0 * t, -2.0 * t));
    float ink = cos(4.33 * eddy.x + t) + sin(5.74 * eddy.y - 2.0 * t);
    float pool = bell(2.2 * ink);
    float lace = bell(11.0 * (abs(ink) - 0.38));
    col = pigment(0.39 + 0.087 * ink) * (0.069 + 0.32 * pool);
    col += pigment(0.55) * (0.067 + 0.16 * glow) * lace;
    col += pigment(0.092) * 0.54 * bell(5.0 * (length(p) - 0.62));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    vec2 cloudWindow = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 54.0); }
    vec2 starWindow = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 11.0); }
    col = 0.79 * col + 1.04 * nebula(rot(cloudWindow, 2.35), t, 0.19, rot(starWindow, 2.35));
    vec2 serum = vista * 2.17 + vec2(0.19 * cos(2.0 * t + 1.51 * vista.y), 0.33 * sin(t - 1.31 * vista.x));
    float capillary = sin(serum.x * 4.46 + 2.3 * sin(serum.y + t) + 9.21 * vaporAt(serum));
    float cells = cos(serum.y * 3.28 + 4.02 * sin(serum.x - t) + 4.38 * densityAt(serum * 5.15));
    float membrane = abs(capillary - cells);
    col = 0.57 * col + pigment(0.59) * (0.081 + 0.17 * bell(6.5 * membrane) + 0.29 * bell(64.0 * membrane));
    col = vesicles(col, vista + vec2(0.16 * cos(t), 0.0), t, -0.13);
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
        float s = v.y + 0.5 * v.z;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(1.31 * hit.y + 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.46 * smoothstep(0.8, 0.86, radius) - 0.051 * s + 0.054 * sin(2.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * 0.16) * line);
        col += vec3(1.86 * specular * specular + 0.48 * sheen * sheen + 0.26 * line * line);
        // Split the reflected light at grazing angles. Keep the recesses dark.
        float fresnel = 0.05 + 0.95 * rim * rim * rim * rim;
        float horizonLight = v.y + 0.13 * v.x + 0.18 * sin(2.0 * t) + 0.16 * pos.y;
        float aperture = 0.026 + 3.7 * pixel;
        vec3 dispersion = (vec3(horizonLight) + vec3(-0.022, 0.0, 0.031) * rim) / aperture;
        vec3 skylight = vec3(1.0) / (vec3(1.0) + dispersion * dispersion);
        float stripFlash = bell((v.x + 0.37 * v.z - 0.18) / aperture) * smoothstep(-0.39, 0.11, v.y);
        col *= 0.430 + 0.22 * diffuse;
        col += 1.350 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float shell = smoothstep(0.8, 0.86, radius);
        float mercury = ridge(cos(9.6 * s + 3.0 * t));
        col += pigment(-0.15) * (1.0 - shell) * (0.5 + 1.35 * mercury) * (0.53 + 0.16);
        col += pigment(0.52) * shell * (0.5 + 1.79 * rim * rim + 0.75 * line);
        col += vec3(0.87 * mercury * sheen);
        vec3 inner = pos + 0.27 * refract(ray, n, 0.67);
        float billow = sin(13.0 * inner.x + 4.0 * t) + sin(11.0 * inner.z - 5.0 * t);
        float cloud = cos(8.71 * inner.y + 2.61 * billow);
        float jewel = bell((abs(cloud) - 0.45) / (0.081 + 19.0 * pixel));
        col += pigment(0.052) * (1.0 - shell) * (0.36 + 1.77 * jewel) * (0.38 + mercury);
        col += vec3(0.56 * jewel * line) * (1.0 - shell);
        col *= 1.0 - 0.41 * shell * (1.0 - rim);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        float tissue = sin(19.0 * pos.x + 11.0 * sin(4.0 * pos.y + t) + 17.0 * pos.z);
        col += pigment(0.04) * (0.212 + rim) * bell(7.8 * tissue);
        col = mix(haze, col * 0.72, coverage);
    }

    col = vesicles(col, vista * 0.43, -t, 0.54);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.02 + 0.22 * sin(4.0 * t), 4.35); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
