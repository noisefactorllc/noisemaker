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
    vec3 q = vec3(rot(point.xy, 0.108 * sin(3.0 * t) + 0.11 * cos(2.0 * t)), point.z);
    q = vec3(rot(q.xz, 0.41 * sin(2.0 * t)), q.y);
    float arch = 0.21 * sin(2.6 * q.x + 3.0 * t + 0.63 * sin(t - 2.71 * q.x));
    vec2 spine = q.yz - vec2(0.092 * cos(3.0 * t + 2.63 * q.x - 1.16 * sin(t + q.x)), arch);
    float along = clamp(q.x, -1.19, 1.19);
    float turn = along * (4.0 + 0.73 * sin(3.0 * t)) + 4.0 * t + 0.24 * 1.71;
    vec2 s = rot(spine, turn);
    float mouth = 0.318 + 0.084 * 0.18 + 0.097 * sin(3.2 * along - 5.0 * t);
    float tube = length(vec3(abs(s.x) - mouth, s.y, q.x - along)) - 0.079;
    float beat = ridge(cos(5.0 * q.x - 6.0 * t));
    float core = length(vec3(cell(q.x * 3.4) / 3.4, spine)) - 0.084 - 0.039 * beat;
    float d = min(tube * 0.416, max(abs(q.x) - 1.32, core * 0.67));
    float stripe = q.x + 0.51 * s.y + 0.23 * sign(s.x) * smoothstep(0.14, 0.24, length(s));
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

// Project a series of ridges through moving haze. Near spires cross the distant light.
vec3 basin(vec2 uv, float t, float tint, float horizon, float spires) {
    float path = 0.67 * sin(t + 7.02) + 0.14 * cos(2.0 * t);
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
    if (sky.y > 0.84) { return air; }
    // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
    float best = 1.0;
    float travel = 4.0;
    float prev = 0.24;
    float lastZ = 0.29;
    vec2 offset = vec2(0.69 * path, 0.17 * sin(t));
    float terrainHeight = 0.0;
    vec3 slopeRay = vec3(uv.x, sky.y + 0.24, 1.0);
    if (rigChanged()) {
        vec3 groundEye = rigOrigin(vec3(offset.x, 0.0, offset.y), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 2.0);
        slopeRay = rigDirection(vec3(slopeRay.xy * rigFov(), slopeRay.z), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        offset = groundEye.xz;
        terrainHeight = groundEye.y;
    }
    for (int k = 0; k < 14; k++) {
        float depth = 0.41 + 0.083 * float(k) + 0.0151 * float(k * k);
        vec2 footprint = vec2(uv.x * depth, depth) + offset;
        if (rigChanged()) { footprint = offset + slopeRay.xz * depth; }
        float baseRock = densityAt(footprint * vec2(2.21, 1.44));
        float rough = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
        float reliefY = (0.69 + spires * 0.36) * baseRock + 0.129 * rough - 0.531;
        float gap = (sky.y + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
        if (rigChanged()) { gap = terrainHeight + slopeRay.y * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21; }
        if (gap < best) {
            best = gap;
            travel = mix(lastZ, depth, clamp(prev / max(0.0001,prev - gap), 0.0, 1.0));
        }
        if (gap < -0.005) { break; }
        lastZ = depth;
        prev = gap;
    }
    if (best < 0.03) {
        vec2 hit = vec2(uv.x * travel,travel) + offset;
        if (rigChanged()) { hit = offset + slopeRay.xz * travel; }
        vec2 mapUV = hit * vec2(2.21, 1.44);
        float base = densityAt(mapUV);
        float slopeX = densityAt(mapUV + vec2(0.047,0.0)) - base;
        float slopeZ = densityAt(mapUV + vec2(0.0,0.054)) - base;
        vec3 normal = normalize(vec3(-slopeX,0.02,-0.69 * slopeZ));
        float lit = max(0.0,dot(normal,vec3(0.75,0.33,0.57)));
        float strata = densityAt(hit * 11.2 + vec2(travel * 6.0,sky.y * travel * 39.0));
        float fade = smoothstep(0.47,4.9,travel);
        vec3 rock = pigment(tint + 0.073) * (0.059 + 0.14 * strata + 0.26 * fade);
        rock += glowColor * (0.13 + 0.93 * bell(2.3 * ray)) * lit * (strata * 0.65 + 0.19);
        rock += glowColor * 0.35 * bell(91.0 * best) * strata;
        air = mix(air,rock,(1.0 - 0.56 * fade) * (1.0 - smoothstep(-0.006,0.005,best)));
    }
    return air;
}

// Foreshorten the windings about the horizon and resolve them against the axle.
vec3 terminal(vec3 sky, vec2 uv, float t) {
    float x = abs(uv.x);
    float aa = 1.48 / (resolution.y * zoom);
    float foot = length(vec2(x, 3.9 * (uv.y + 0.062)));
    float pulse = ridge(cos(6.0 * t));
    float head = length(vec2(x, uv.y - 1.212));
    vec3 brass = pigment(0.46) + vec3(0.063);
    vec3 plasma = pigment(-0.111) + vec3(0.058);
    vec3 col = sky * (1.0 - 0.91 * bell(4.7 * foot));
    col += plasma * (0.15 + 0.41 * pulse) * bell(5.84 * head);
    if (x > 0.31 || uv.y < -0.26 || uv.y > 1.46) { return col; }

    // Rubbed metal against the pavement. Carry the rim into its reflection.
    float baseZ = sqrt(max(0.0, 0.207 * 0.207 - x * x));
    float baseY = uv.y + 0.062 + 0.256 * baseZ;
    float polish = bell(29.0 * (uv.x - 0.35 * baseZ));
    float ground = 1.0 - smoothstep(0.207 - aa, 0.207 + aa, foot);
    col = mix(col, brass * (0.08 + 0.42 * polish), ground);
    col += plasma * bell(49.0 * (baseY + 0.033)) * smoothstep(-0.26, -0.15, uv.y) * (0.14 + polish) * (1.0 - smoothstep(0.17, 0.22, x));
    float h = uv.y + (0.58 - uv.y) * 0.42 * baseZ;
    float heel = 1.0 - smoothstep(0.027, 0.19, h);
    float cap = smoothstep(1.01, 1.105, h) * (1.0 - smoothstep(1.107, 1.17, h));
    float radius = 0.049 + 0.158 * heel + 0.072 * cap;
    float z = sqrt(max(0.0, radius * radius - x * x));
    float angle = atan(uv.x, z + 0.0001);
    float lathe = h + (h - 0.58) * 0.42 * (baseZ - z);
    float ridgeY = abs(cell(19.0 * lathe));
    float flute = bell(19.0 * sin(8.0 * angle + 4.0 * lathe));
    float highlight = bell(8.6 * (angle - 0.45 + 0.21 * sin(2.0 * t)));
    vec3 metal = brass * (0.056 + 1.27 * highlight + 0.38 * flute + 0.21 * bell(9.0 * ridgeY));
    metal += plasma * (0.053 + 0.79 * pulse) * bell(5.7 * (angle - 1.26));
    metal += vec3(0.89) * bell(19.0 * (angle + 0.53)) * (0.21 + heel + cap);
    metal += plasma * (0.37 + 1.93 * polish) * bell(179.0 * (baseY - 0.019));
    float d = max(max(-baseY, h - 1.21), x - radius);
    col = mix(col, metal, 1.0 - smoothstep(-aa, aa, d));

    // Keep the rear arc behind the shaft. A current travels up the helix.
    if (uv.y > 0.13 && uv.y < 1.1) {
        float turn = clamp(floor((uv.y - 0.149) / 0.148), 0.0, 5.0);
        float yc = 0.223 + turn * 0.148;
        float charge = ridge(cos(turn * 1.14 - 5.0 * t));
        float r = 0.135 + 0.026 * cos(turn * 1.14 - 5.0 * t) + 0.031 * 0.18;
        float side = sqrt(max(0.0, r * r - x * x));
        float slope = (yc - 0.58) * 0.49;
        float delta = uv.y - yc - 0.077 * uv.x * sin(3.0 * t + turn);
        float front = delta - slope * side;
        float rear = delta + slope * side;
        float wire = length(vec2(max(x - r, 0.0), front));
        float back = length(vec2(max(x - r, 0.0), rear));
        float roll = sqrt(max(0.0, 1.0 - wire * wire / 0.000361));
        float a = atan(uv.x, side + 0.0001);
        float chase = ridge(cos(4.0 * a - turn + 6.0 * t));
        vec3 enamel = plasma * (0.049 + 0.31 * roll + 1.19 * chase * roll + 0.32 * charge);
        enamel += (brass + vec3(0.42)) * (0.28 + 1.91 * chase) * bell(284.0 * (front - 0.009 * roll));
        enamel += vec3(0.58) * bell(12.0 * (a + 0.51)) * roll;
        float exposed = smoothstep(0.049 - aa, 0.049 + aa, x);
        col = mix(col, plasma * (0.13 + 0.5 * charge), exposed * (1.0 - smoothstep(0.015 - aa, 0.015 + aa, back)));
        col = mix(col, enamel, 1.0 - smoothstep(0.019 - aa, 0.019 + aa, wire));
        col += plasma * (0.11 + 0.65 * charge) * bell(59.0 * wire) * (1.0 - smoothstep(0.052, 0.074, abs(uv.y - yc)));
    }
    float crownZ = sqrt(max(0.0, 0.081 * 0.081 - head * head));
    vec3 n = vec3(uv.x, uv.y - 1.212, crownZ) / 0.081;
    float key = ridge(dot(n, vec3(0.36, 0.62, 0.69)));
    vec3 sphere = brass * (0.14 + 0.75 * n.z) + plasma * (0.42 + 1.6 * pulse) * (1.0 - n.z);
    sphere += vec3(2.2 * key + 0.56 * bell(9.4 * (n.y + 0.29))) * n.z;
    col = mix(col, sphere, 1.0 - smoothstep(0.081 - aa, 0.081 + aa, head));
    return col + plasma * (0.21 + pulse) * bell(87.0 * (head - 0.087)) * (1.0 - smoothstep(0.12, 0.22, head));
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
    windowUV.x = windowUV.x * 1.07;

    vec2 drift = vec2(0.153 * cos(t), 0.084 * sin(2.0 * t));
    p -= drift;
    float lens = 3.11 + 0.144 * sin(4.0 * t);
    vec3 ray = normalize(vec3(p, -lens));
    vec3 origin = vec3(0.0, 0.0, 3.55);
    if (rigChanged()) {
        origin = rigOrigin(origin, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.55);
        ray = rigDirection(normalize(vec3(ray.xy * rigFov(), ray.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
    }
    // Clip against the coil envelope in its rotated cross-section.
    float tilt = 0.108 * sin(3.0 * t) + 0.11 * cos(2.0 * t);
    float swivel = 0.41 * sin(2.0 * t);
    vec2 slope = rot(ray.xy, tilt);
    vec2 axisRay = vec2(rot(vec2(slope.x, ray.z), swivel).y, slope.y);
    vec2 axisStart = vec2(origin.z * cos(swivel), 0.0);
    if (rigChanged()) {
        vec2 axisOffset = rot(origin.xy, tilt);
        axisStart = vec2(rot(vec2(axisOffset.x, origin.z), swivel).y, axisOffset.y);
    }
    float projected = -dot(axisStart, axisRay);
    float raySquare = max(0.000001, dot(axisRay, axisRay));
    float cylinder = projected * projected - raySquare * (dot(axisStart, axisStart) - 0.81 * 0.81);
    float halfSpan = sqrt(max(0.0, cylinder));
    float reach = 1.56;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float globe = sqrt(max(0.0, entry));
    float travel = max(aim - globe, (projected - halfSpan) / raySquare);
    if (rigChanged()) { travel = max(0.001, travel); }
    float farSide = min(aim + globe, (projected + halfSpan) / raySquare);
    float envelope = smoothstep(0.0, 0.094, cylinder) * smoothstep(0.0, 0.17, farSide - travel);
    float cone = 1.0 / (lens * zoom * resolution.y);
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
        if (entry < 0.0 || cylinder < 0.0 || travel > farSide) { break; }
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
        travel += hit.x * 0.92;
    }
    travel = surfaceTravel;
    pos = origin + travel * ray;
    hit = surfaceHit;
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, gapPixels);
    // Wide standing waves meet an electrical discharge behind the coils.
    // The opaque part of a hit replaces the environment completely.
    if (coverage < 1.0) {
        vec2 wall = p + 0.7 * drift;
        float arc = wall.y - 0.15 * sin(4.0 * wall.x + 3.0 * t);
        float hum = sin(14.0 * wall.x - 6.0 * t) + 0.47 * sin(31.0 * wall.x + 5.0 * t);
        float spark = ridge(cos(4.0 * wall.x - 7.0 * t));
        float wave = abs(arc - 0.037 * hum) - 0.48 - 0.21 * cos(3.0 * wall.x + 4.0 * t);
        col = pigment(-0.096) * (0.042 + 0.26 * bell(2.02 * arc));
        col += pigment(0.16) * (0.098 + 0.72 * spark) * bell(6.8 * wave);
        col += pigment(0.42) * (0.25 + 1.29 * spark) * bell(27.0 * (arc - 0.086 * hum));
        col += vec3(0.28 * spark * bell(58.0 * (arc - 0.086 * hum)));
        col += pigment(0.06) * (0.023 + 0.29 * glow) * bell(closest * 15.0) * envelope * smoothstep(0.0, 0.24, entry);
        col = 0.52 * col + 0.79 * basin(windowUV, t, 0.43, -0.34, 0.7);
        vec2 gridUV = vista + vec2(0.08 * cos(t), 0.81);
        float corona = 0.52 + 0.41 * sin(t * 4.0);
        float lightning = abs(gridUV.y - 0.84 + 0.33 * sin(1.8 * gridUV.x + t) + 0.14 * sin(8.0 * gridUV.x + 3.0 * t) + 0.29 * vaporAt(9.0 * gridUV + vec2(cos(2.0 * t + gridUV.y), sin(t - 4.73 * gridUV.x))));
        col += pigment(-0.13) * (0.09 + 0.32 * corona) * bell(2.0 * (gridUV.y - 0.8));
        col += (pigment(-0.11) + vec3(0.26)) * corona * (2.16 * bell(177.0 * lightning) + 0.77 * bell(14.0 * lightning));
        float slack = 1.31 * 1.31 - gridUV.x * gridUV.x;
        float wire = gridUV.y - 1.238 + slack * (0.288 + 0.032 * sin(3.0 * t) + 0.044 * 0.24);
        float ropeY = wire + 0.052 * (1.0 - step(-0.026,wire));
        float rope = abs(ropeY);
        float spec = sqrt(max(0.0,1.0 - rope * rope * 7311.0));
        float clamps = abs(fract(8.0 * gridUV.x) - 0.5);
        float power = ridge(cos(gridUV.x * 6.31 - 5.0 * t));
        col = mix(col, pigment(0.458) * (0.062 + 0.17 * spec + (0.72 + power) * bell(476.0 * (ropeY - 0.008 * spec))), 1.0 - smoothstep(0.008, 0.014, rope));
        col += pigment(0.472) * bell(34.0 * length(vec2(0.155 * clamps, wire))) * (0.31 + 1.86 * power);
        col = tessellate(col, gridUV, t, 0.39, -drift.x);
        col = terminal(col, vec2(abs(gridUV.x) - 1.31, gridUV.y), t + 0.29 * smoothstep(-1.0, 1.0, gridUV.x));
    }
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
        float s = v.y - v.x;
        float contact = clamp(0.6 * field(pos + 0.06 * n, t).x / 0.06
            + 0.4 * field(pos + 0.19 * n, t).x / 0.19, 0.0, 1.0);
        vec3 key = normalize(vec3(-0.55 + 0.82 * cos(3.0 * t), 0.57 + 0.24 * sin(4.0 * t), 0.48));
        float diffuse = clamp(dot(n, key), 0.0, 1.0);
        float sheen = bell(8.0 * (s - 0.38 - 0.41 * sin(3.0 * t))) + 0.56 * bell(12.0 * (v.y + 0.48));
        float specular = ridge(max(dot(v, key), 0.0));
        float cut = cell(1.91 * hit.y - 5.0 * t / TAU);
        float line = bell(cut / (0.019 + 0.048 * 0.16 + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.104 * hit.y + 0.058 * s + 0.101 * sin(3.0 * t);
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
        col += 1.070 * (0.47 + 1.9 * fresnel) * (skylight + pigment(tint + 0.125) * (2.81 * stripFlash + 0.25 * sheen));
        float charge = ridge(cos(6.0 * hit.y - 6.0 * t));
        float bands = bell(19.0 * cell(5.4 * hit.y + 7.0 * t / TAU));
        col += pigment(0.47) * (0.26 + 2.4 * charge) * (0.33 + bands);
        col += vec3(1.07 * charge * bands);
        // Thin brass ferrules run along each live strand.
        float coupler = abs(cell(3.4 * hit.y));
        float collar = 1.0 - smoothstep(0.056, 0.082 + 7.0 * pixel, coupler);
        float joint = bell((coupler - 0.092) / (0.021 + 5.0 * pixel));
        float surge = ridge(cos(5.9 * hit.y - 7.0 * t));
        col = mix(col, pigment(0.479) * (0.35 + 1.8 * sheen + 1.43 * diffuse), collar);
        col += joint * (vec3(0.41) + pigment(0.461) * (0.57 + 3.43 * surge));
        col *= (0.21 + 0.91 * shade) * (0.32 + 0.92 * contact) * (0.8 + 0.62 * glow);
        float arcSkin = 0.18 + 0.82 * ridge(cos(67.0 * pos.x + 35.0 * pos.y - t * 6.0));
        col += pigment(-0.097) * arcSkin * (rim + 0.53 * specular);
        col = mix(haze, col * 0.72, coverage);
    }

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / 1.07, windowUV.y), 3.11 + 0.144 * sin(4.0 * t), 2.9) * vec2(1.07, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / 1.07, windowUV.y), 3.11 + 0.144 * sin(4.0 * t), 4.35) * vec2(1.07, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
