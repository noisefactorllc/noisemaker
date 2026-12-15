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
    vec3 q = vec3(rot(point.xy, 0.227 * sin(3.0 * t) + 0.11 * cos(2.0 * t)), point.z);
    q = vec3(rot(q.xz, 0.41 * sin(2.0 * t)), q.y);
    float arch = 0.14 * sin(2.6 * q.x + 3.0 * t);
    vec2 spine = q.yz - vec2(0.068 * cos(3.0 * t + q.x), arch);
    float along = clamp(q.x, -1.19, 1.19);
    float turn = along * (4.0 + 0.73 * sin(3.0 * t)) + 4.0 * t + mid * 1.71;
    vec2 s = rot(spine, turn);
    float mouth = 0.318 + 0.084 * bass + 0.097 * sin(3.2 * along - 5.0 * t);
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
    vec2 lamp = sky - vec2(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    float ray = length(lamp);
    float wisps = vaporAt(sky * vec2(1.81, 8.14) + vec2(0.32 * cos(t), 0.24 * sin(t)));
    float sun = 1.0 - smoothstep(0.146, 0.155, ray);
    vec3 glowColor = pigment(tint + 0.33) + vec3(0.23, 0.12, 0.09);
    vec3 air = pigment(tint) * (0.028 + 0.52 * bell(2.76 * sky.y) * (0.38 + wisps));
    air += glowColor * (2.77 * sun + 1.4 * bell(3.3 * ray) + 0.31 * bell(24.0 * lamp.y)) * (0.15 + 1.19 * wisps);
    air += pinlights(sky, 13.0, t, tint, 0.0) * smoothstep(0.13, 0.92, sky.y);
    if (sky.y > 0.84) { return air; }
    // Follow a viewing ray over the basalt bed, retaining the closest grazing hit.
    float best = 1.0;
    float travel = 4.0;
    float prev = 0.24;
    float lastZ = 0.29;
    vec2 offset = vec2(0.69 * path, 0.17 * sin(t));
    for (int k = 0; k < 14; k++) {
        float depth = 0.41 + 0.083 * float(k) + 0.0151 * float(k * k);
        vec2 footprint = vec2(uv.x * depth, depth) + offset;
        float baseRock = densityAt(footprint * vec2(2.21, 1.44));
        float rough = abs(sin(12.0 * footprint.x + 9.4 * footprint.y + 6.0 * baseRock));
        float reliefY = (0.69 + spires * 0.36) * baseRock + 0.129 * rough - 0.531;
        float gap = (sky.y + 0.24) * depth - reliefY - 0.36 * smoothstep(0.5, 1.51, depth) + 0.21;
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

// A stack of glistening porcelain insulators around the iron core.
vec3 pylon(vec3 sky, vec2 uv, float t, float tint) {
    float x = abs(uv.x);
    float h = uv.y - (0.18 + 0.11 * sin(t)) * sqrt(max(0.0,0.021 - x * x));
    float tooth = cos(53.0 * h);
    float collar = smoothstep(0.425,0.474,h) * (1.0 - smoothstep(0.795,0.84,h));
    float width = 0.044 + 0.084 * smoothstep(0.41, 0.78, 1.0 - h) + collar * (0.046 + 0.029 * tooth) + 0.087 * bell(38.0 * (h - 0.86));
    float d = max(x - width, h - 0.89);
    float head = length(vec2(x,uv.y - 0.916));
    float thick = sqrt(max(0.0,width * width - x * x));
    vec3 norm = normalize(vec3(uv.x, width * collar * 1.61 * sin(53.0 * h),thick + 0.0001));
    float spec = ridge(dot(norm,vec3(-0.61,0.43,0.665)));
    vec3 iron = pigment(tint - 0.12) * (0.062 + 0.24 * norm.z + 0.31 * bell(83.0 * d) + 0.143 * collar * tooth);
    iron += pigment(tint + 0.041) * (2.16 * spec * spec + 1.18 * collar * bell(10.0 * (tooth - 0.24)));
    iron = mix(iron,pigment(tint) * (0.49 + 1.64 * bell(91.0 * length(uv - vec2(-0.012,0.94)))),1.0 - smoothstep(0.051,0.058,head));
    d = min(d,head - 0.054);
    float flash = ridge(cos(6.0 * t));
    float spark = length(vec2(x, h - 0.946));
    float light = bell(spark * 8.22) + 3.8 * bell(spark * 34.0);
    return mix(sky, iron, 1.0 - smoothstep(-0.003, 0.004, d)) + pigment(tint) * light * (0.34 + flash);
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
    // Clip against the coil envelope in its rotated cross-section.
    float tilt = 0.227 * sin(3.0 * t) + 0.11 * cos(2.0 * t);
    float swivel = 0.41 * sin(2.0 * t);
    vec2 slope = rot(ray.xy, tilt);
    vec2 axisRay = vec2(rot(vec2(slope.x, ray.z), swivel).y, slope.y);
    vec2 axisStart = vec2(origin.z * cos(swivel), 0.0);
    float projected = -dot(axisStart, axisRay);
    float raySquare = max(0.000001, dot(axisRay, axisRay));
    float cylinder = projected * projected - raySquare * (dot(axisStart, axisStart) - 0.81 * 0.81);
    float halfSpan = sqrt(max(0.0, cylinder));
    float reach = 1.56;
    float aim = -dot(origin, ray);
    float entry = reach * reach - dot(origin, origin) + aim * aim;
    float globe = sqrt(max(0.0, entry));
    float travel = max(aim - globe, (projected - halfSpan) / raySquare);
    float farSide = min(aim + globe, (projected + halfSpan) / raySquare);
    float envelope = smoothstep(0.0, 0.094, cylinder) * smoothstep(0.0, 0.17, farSide - travel);
    float cone = 1.0 / (lens * zoom * resolution.y);
    float closest = 1.0;
    vec3 pos = origin;
    vec2 hit = vec2(1.0);
    for (int i = 0; i < 66; i++) {
        if (entry < 0.0 || cylinder < 0.0 || travel > farSide) { break; }
        pos = origin + travel * ray;
        hit = field(pos, t);
        closest = min(closest, hit.x);
        if (hit.x < max(0.00045, 0.56 * cone * travel)) { break; }
        travel += hit.x * 0.92;
    }
    float pixel = max(0.0005, cone * travel);
    float radius = length(pos);
    float coverage = 1.0 - smoothstep(0.34, 1.55, closest / pixel);
    // Wide standing waves meet an electrical discharge behind the coils.
    // The opaque part of a hit replaces the environment completely.
    if (coverage < 1.0 || hit.x >= 2.0 * pixel) {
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
        float lightning = abs(gridUV.y - 0.84 + 0.33 * sin(1.8 * gridUV.x + t) + 0.14 * sin(8.0 * gridUV.x + 3.0 * t) + 0.29 * vaporAt(9.0 * gridUV + vec2(cos(t), sin(t))));
        col += pigment(-0.13) * (0.09 + 0.32 * corona) * bell(2.0 * (gridUV.y - 0.8));
        col += (pigment(-0.11) + vec3(0.26)) * corona * (2.16 * bell(177.0 * lightning) + 0.77 * bell(14.0 * lightning));
        float wire = gridUV.y - 0.641 - gridUV.x * gridUV.x * 0.259;
        float ropeY = wire + 0.052 * (1.0 - step(-0.026,wire));
        float rope = abs(ropeY);
        float spec = sqrt(max(0.0,1.0 - rope * rope * 7311.0));
        float clamps = abs(fract(8.0 * gridUV.x) - 0.5);
        float power = ridge(cos(gridUV.x * 6.31 - 5.0 * t));
        col = mix(col, pigment(0.458) * (0.062 + 0.17 * spec + (0.72 + power) * bell(476.0 * (ropeY - 0.008 * spec))), 1.0 - smoothstep(0.008, 0.014, rope));
        col += pigment(0.472) * bell(34.0 * length(vec2(0.155 * clamps, wire))) * (0.31 + 1.86 * power);
        col = pylon(col, vec2(abs(gridUV.x) - 1.31, gridUV.y) * 0.76, t, -0.12);
        col = tessellate(col, gridUV, t, 0.39, -drift.x);
    }
    vec3 haze = col;
    if (coverage > 0.0 && hit.x < 2.0 * pixel) {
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
        float line = bell(cut / (0.019 + 0.048 * treble + 3.4 * pixel));
        float shade = smoothstep(-0.97, 0.64, pos.z);
        float tint = 0.104 * hit.y + 0.058 * s + 0.101 * sin(3.0 * t);
        col = pigment(tint) * (0.19 + 0.78 * diffuse + 1.74 * sheen);
        col += pigment(tint + 0.25 + 0.06 * s) * (1.91 * rim * rim + (1.58 + 1.39 * treble) * line);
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

    col = pylon(col, (vista + vec2(1.79, 1.15)) * 0.52, -t, 0.41);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 flowUV = windowUV + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(windowUV.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(flowUV, -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
