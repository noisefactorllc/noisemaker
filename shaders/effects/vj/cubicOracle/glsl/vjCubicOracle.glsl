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
    vec3 q = vec3(rot(point.xy, 0.19 * sin(4.0 * t) + 0.6 * 0.24 + 0.19), point.z);
    q = vec3(q.x, rot(q.yz, 0.68 * sin(t - 0.28 * sin(2.0 * t)) + 0.48));
    q = vec3(rot(q.xz, 0.61 * sin(3.0 * t)), q.y);
    vec3 a = abs(q);
    float d = max(max(a.x, a.y), a.z) - 0.665;
    float s = 1.0;
    for (int j = 0; j < 2; j++) {
        vec3 v = abs(fract(q * (s / 1.33) + vec3(0.5)) - vec3(0.5));
        float crossCut = min(max(v.x, v.y), min(max(v.y, v.z), max(v.z, v.x)));
        float aperture = 0.203 + 0.059 * 0.18 + 0.113 * sin(3.0 * t + 2.36 * float(j) + 1.17 * cos(t - 1.68 * float(j)));
        d = max(d, (aperture - crossCut) * 1.33 / s);
        s *= 3.0;
    }
    d -= 0.016;
    float stripe = a.x + a.y + a.z - max(max(a.x, a.y), a.z);
    return vec2(d, stripe);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
float seedAt(vec2 id) {
    uint x = uint(int(id.x)) * 1597334677u + uint(int(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return float((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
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

    vec2 drift = vec2(0.34 * sin(2.0 * t), 0.04 * cos(3.0 * t));
    p -= drift;
    float lens = 2.42 + 0.25 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    float reach = 1.47;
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
    // Perspective light boxes sweep past the aperture.
    vec2 room = rot(p + drift * 0.58, 0.25 * sin(3.0 * t) + 0.2 * 0.24);
    vec2 walls = abs(room) * vec2(0.72, 1.0);
    float edge = max(walls.x, walls.y);
    float lane = min(walls.x, walls.y) / max(edge, 0.1);
    float frame = cell(3.2 * log(0.38 + edge) - 3.0 * t / TAU);
    float pulse = bell(10.0 * frame) + 0.48 * bell(23.0 * (frame - 0.139));
    float rails = bell(13.0 * cell(lane * 4.0)) * smoothstep(0.18, 0.6, edge);
    col = pigment(0.43) * (0.087 + 0.48 * pulse + 0.27 * rails);
    col += pigment(0.23) * (0.09 + 0.86 * glow) * (pulse * rails + bell(2.8 * edge));
    col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * smoothstep(0.0, 0.24, entry);
    // A tilted city block rotates inside a sunlit freight bay.
    vec2 yard = vista + vec2(0.18 * sin(t), 0.357);
    float smog = sin(28.0 * yard.y + 1.54 * sin(4.68 * yard.x + t));
    float sun = length(yard - vec2(-0.81 + 0.21 * sin(t), 0.689));
    vec3 factory = pigment(-0.171) * (0.39 + 0.14 * smog + 1.78 * bell(2.4 * sun));
    factory += vec3(1.61, 0.86, 0.31) * (1.0 - smoothstep(0.187, 0.193, sun));
    factory = district(factory, yard, t, -0.196, 14.0, 1.04);
    factory = tessellate(factory, vista + vec2(0.0, 0.407), t, -0.079, drift.x);
    col = 0.18 * col + factory;
    float cubeShadow = length(vec2(vista.x - drift.x, 4.87 * (vista.y + 0.842)));
    col *= 1.0 - 0.81 * bell(1.41 * cubeShadow);
    col += pigment(-0.194) * (0.13 + 0.41 * ridge(cos(3.0 * t))) * bell(16.7 * (cubeShadow - 0.64));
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
        float s = v.x - v.z + v.y;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(2.13 * hit.y - 3.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.097 * s + 0.072 * sin(3.0 * t) + 0.16 * abs(n.y);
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
        col *= 0.460 + 0.22 * diffuse;
        col += 0.930 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float tile = cell(5.0 * hit.y);
        float scan = bell(22.0 * tile) * (0.31 + 1.41 * ridge(cos(9.0 * pos.z + 6.0 * t)));
        col += pigment(0.31) * scan * (0.84 + 0.16);
        col *= 0.38 + 0.62 * smoothstep(0.49, 0.86, radius);
        // Angle-cut tiled cladding has inset luminous sockets.
        vec3 panel = vec3(rot(pos.xy, 0.19 * sin(4.0 * t) + 0.6 * 0.24 + 0.19), pos.z);
        panel = vec3(panel.x, rot(panel.yz, 0.68 * sin(t - 0.28 * sin(2.0 * t)) + 0.48));
        panel = vec3(rot(panel.xz, 0.61 * sin(3.0 * t)), panel.y);
        vec3 grid = abs(fract(panel * 6.767 + vec3(0.5)) - vec3(0.5));
        float bevel = max(grid.x, max(grid.y, grid.z));
        float tracery = bell((bevel - 0.411) / (0.034 + 7.0 * pixel));
        float port = bell((length(grid) - 0.246) / (0.035 + 7.0 * pixel));
        float blink = ridge(cos(23.0 * hit.y - 7.0 * t));
        col *= 1.0 - 0.61 * tracery;
        col += pigment(0.621) * (0.15 + 2.6 * blink) * (0.43 * tracery + port);
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        col *= 0.48 + 0.47 * blink;
        col += pigment(-0.178) * (0.84 * tracery + 0.56 * port) * (0.58 + diffuse);
        col = mix(haze, col * 0.72, coverage);
    }

    float truck = 0.211 * cos(t);
    float railX = abs(vista.x + truck);
    float slope = railX + 0.27 * vista.y;
    float gap = 1.571 - slope;
    float entryZ = clamp((gap - 0.074) / max(0.12, slope), 0.0, 0.104);
    float sideY = vista.y * (1.0 + entryZ);
    float sideD = max(gap - 0.074 - 0.104 * slope, -gap - 0.074);
    float girder = abs(gap) - 0.074;
    float strut = max(girder, abs(fract(4.2 * vista.y) - 0.5) - 0.47);
    float rail = bell(139.0 * (entryZ - 0.083)) + bell(131.0 * (entryZ - 0.01));
    float flange = abs(fract(4.2 * sideY) - 0.5);
    vec3 oxidized = pigment(-0.123) * (0.057 + 0.16 * rail + 0.085 * flange);
    oxidized += pigment(0.089) * (0.14 + 1.12 * ridge(cos(sideY * 7.9 + 3.0 * t))) * bell(108.0 * (entryZ - 0.041));
    col = mix(col, oxidized, 1.0 - smoothstep(-0.003,0.004,sideD));
    float rivet = bell(115.0 * length(vec2(girder + 0.031, 0.237 * (fract(4.2 * vista.y) - 0.5))));
    float guide = bell(174.0 * (girder + 0.017));
    vec3 iron = pigment(-0.133) * (0.026 + 0.43 * bell(112.0 * strut));
    iron += pigment(-0.141) * ((0.51 + 1.43 * ridge(cos(12.0 * vista.y + t * 3.0))) * rivet + 0.28 * guide);
    col = mix(col, iron, 1.0 - smoothstep(-0.003, 0.004, strut));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
