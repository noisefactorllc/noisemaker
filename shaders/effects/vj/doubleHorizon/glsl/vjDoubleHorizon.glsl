#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
uniform float bass;
uniform float mid;
uniform float treble;
uniform float hue;
uniform float glow;
uniform sampler2D pathTex;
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

// Pixel footprint controls the core. The wider optical halo stays in field units.
vec3 neon(float d, float width, float tint) {
    float span = max(width, 0.55 * fwidth(d));
    float core = bell(d / span) * (width / span);
    float halo = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3(0.55 * core * core);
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
    float path = 0.67 * sin(t + 2.34) + 0.14 * cos(2.0 * t);
    vec2 sky = vec2(uv.x + 0.14 * path, uv.y - horizon);
    vec2 airUV = sky;
    if (rigChanged()) { airUV = rigLayerUV(uv, 1.0, 24.0) + vec2(0.14 * path, -horizon); }
    vec2 lamp = airUV - vec2(0.77 + 0.34 * sin(t), 0.41 + 0.09 * cos(2.0 * t));
    float ray = length(lamp);
    float wisps = vaporAt(airUV * vec2(1.81, 8.14) + vec2(0.32 * cos(t), 0.24 * sin(t)));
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

// Interlocking mineral spires with different facet normals on the lit and shadow sides.
vec3 crystalBed(vec3 behind, vec2 uv, float t, float tint, float freq, float size) {
    float tallest = size * 1.06 * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(uv.x)));
    if (!rigChanged() && uv.y > 0.26 + 1.73 * tallest) { return behind; }
    vec3 bedEye = vec3(0.14 * sin(t), 0.0, 0.0);
    vec3 bedRay = vec3(uv, 1.0);
    if (rigChanged()) {
        bedEye = rigOrigin(bedEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 1.0);
        bedRay = rigDirection(normalize(vec3(bedRay.xy * rigFov(), bedRay.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        if (bedRay.z < 0.001) { return behind; }
    }
    vec3 result = behind;
    for (int k = 0; k < 3; k++) {
        float layer = float(k);
        float depth = 1.18 - layer * 0.245;
        float eyeX = 0.14 * sin(t);
        float x = (uv.x * depth + eyeX) * freq + 3.71 * layer;
        float bedY = uv.y * depth;
        if (rigChanged()) {
            if (depth <= bedEye.z) { continue; }
            vec2 stone = bedEye.xy + bedRay.xy * ((depth - bedEye.z) / bedRay.z);
            x = stone.x * freq + 3.71 * layer;
            bedY = stone.y;
        }
        float id = floor(x);
        float rnd = seedAt(vec2(id, 9.0 + layer));
        float grade = seedAt(vec2(id, 28.0 + layer));
        float center = (id + 0.5 - 3.71 * layer) / freq;
        float height = size * (0.34 + 0.72 * rnd) * (0.29 + 0.87 * smoothstep(0.25, 1.38, abs(center)));
        float v = (bedY - 0.044 * layer + 0.12 * grade) / max(0.04, height);
        float u = fract(x) - 0.5 + (grade - 0.5) * 0.28 * clamp(v, 0.0, 1.0);
        float width = (0.19 + 0.08 * grade) * min(1.0 + 0.32 * v, 2.34 * (1.0 - v));
        float edge = max(abs(u) - width, -v - 0.14);
        float seam = u + width * clamp(0.37 * uv.x - 0.11, -0.79, 0.79);
        float shoulder = smoothstep(0.55,0.57,v);
        float inset = max(0.0,width - abs(u));
        vec3 norm = normalize(vec3(sign(seam) * 0.8 + uv.x * 0.36, shoulder, 0.68));
        float ridgeLine = max(edge, min(abs(seam), abs(v * 0.39 + u * 0.41 - 0.19)) - 0.008);
        float aa = max(0.008, 1.17 * freq / (resolution.y * zoom));
        float front = smoothstep(-aa, aa, seam);
        float inside = 1.0 - smoothstep(-aa, aa, edge);
        vec3 eye = normalize(vec3(uv.x,uv.y,1.0));
        if (rigChanged()) { eye = normalize(bedRay); }
        vec3 env = reflect(eye,vec3(norm.xy,-norm.z));
        float reflection = ridge(cos(8.41 * env.x + 4.0 * env.y + 2.0 * t + 4.36 * rnd));
        float band = bell(7.0 * (env.y - 2.41 * inset + 0.46));
        vec3 gem = pigment(tint + 0.18 * rnd - 0.17 * front) * (0.044 + 0.41 * reflection + 0.31 * front * grade + 0.36 * band + 0.24 * shoulder);
        gem += behind * (0.17 + 0.21 * band);
        float rim = bell(edge / aa) + 0.59 * bell(ridgeLine / aa);
        float glints = bell(21.0 * length(vec2(u, v - 1.0)));
        result = mix(result, gem * (1.0 - 0.21 * layer), inside);
        result += (pigment(tint + 0.28 * rnd) + vec3(0.23)) * (rim * (0.21 + 1.41 * reflection) + glints * (1.3 + 2.1 * glow));
    }
    return result;
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
    if (view.y >= 0.0) { return sky + pigment(tint) * 0.31 * bell(26.0 * view.y); }
    float sea = max(0.0, -view.y);
    float z = 1.0 / (0.09 + sea);
    vec2 p = vec2(view.x * z, z);
    float swell = sin(3.6 * p.x - 3.0 * t + 4.72 * z) + 0.39 * sin(9.41 * p.x + 7.0 * t);
    float chop = sin(24.0 * z + 2.3 * swell + 5.0 * t) + 0.58 * sin(33.2 * z + 4.0 * p.x - 4.0 * t);
    float x = view.x - 0.088 * swell - 0.041 * chop;
    float caustic = ridge(clamp(0.7 * chop, 0.0, 1.0));
    float lampPath = bell((x - lamp) * (4.27 + 0.51 * z));
    float bounce = bell(2.36 * (x + 0.18 * sin(2.0 * t)));
    float foil = bell(5.64 * (chop - 0.39)) * smoothstep(0.02, 0.18, sea);
    vec3 surface = pigment(tint - 0.16) * (0.045 + 0.126 * caustic + 0.17 * bounce);
    surface += pigment(tint) * (0.09 + 1.62 * lampPath + 0.87 * bounce) * (0.14 + foil + 1.14 * caustic);
    surface += vec3(0.67 * lampPath * caustic);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 0.85;

    p = rot(p, 0.121 * sin(2.0 * t));
    float sky = p.y - 0.034 * sin(3.0 * p.x + t);
    float horizon = abs(sky);
    float sunX = p.x - 0.86 * sin(2.0 * t);
    float sunY = 0.297 + 0.16 * cos(3.0 * t);
    float sea = 1.0 - smoothstep(-0.014, 0.014, sky);
    float water = sea * 0.062 * sin(71.0 * sky + 6.0 * t + 4.0 * p.x);
    float sun = length(vec2(sunX + water, horizon - sunY)) - 0.26;
    float disc = 1.0 - smoothstep(-0.012, 0.012, sun);
    float echo = cell(6.38 * horizon + 0.224 * sin(4.0 * p.x - 4.0 * t) - 3.0 * t / TAU);
    float heat = 0.26 + 0.61 * ridge(cos(6.0 * horizon - 3.0 * t));
    col = pigment(0.11 + 0.15 * horizon) * (0.11 + 0.36 * bell(2.3 * sky));
    col += pigment(0.43 + 0.061 * sky) * (disc + 0.64 * bell(5.5 * sun)) * heat;
    col += pigment(0.49) * 0.56 * bell(19.0 * sky);
    col += neon(echo, 0.038, 0.159 + 0.036 * p.x) * (0.098 + 0.34 * sea) * bell(2.39 * sky);
    col *= 1.0 - 0.39 * sea + 1.92 * water;
    // A sheet of ice breaks up the mirrored horizon.
    vec2 fjord = vista + vec2(0.136 * sin(t), 0.28);
    vec3 blue = vec3(0.0);
    if (fjord.y > -0.077) {
        blue = basin(windowUV, t, -0.062, -0.19, 0.12);
        blue = crystalBed(blue, fjord, t, -0.043, 8.0, 0.66);
    }
    blue = inlet(blue, fjord, t, 0.16, -0.86 * sin(2.0 * t));
    col = blue + 0.67 * col;

    // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
    float aura = 0.0;
    float nearest = 1000.0;
    float radial = 10.0;
    float span = 1.0;
    float z = 0.0;
    float flow = 0.0;
    vec2 local = vec2(0.0);
    vec2 tangent = vec2(1.0, 0.0);
    // Projection scales sin(a) by a positive bounded factor. Invert its
    // envelope on each monotone quarter, including the halo and both endpoints.
    float maxHeight = 0.426 + 0.082 * sin(4.0 * t) + 0.211 * bass;
    float depthLimit = length(vec2(maxHeight, 0.467)) / 3.3;
    for (int side = 0; side < 2; side++) {
        float x = (1.0 - 2.0 * float(side)) * p.x;
        if (!rigChanged() && x < -0.315) { continue; }
        float lower = (x - 0.315) * (1.0 - depthLimit) / 1.32;
        float upper = (x + 0.315) * (1.0 + depthLimit) / 1.32;
        int first = int(floor(clamp(asin(clamp(lower, 0.0, 1.0)) * (76.0 / TAU), 0.0, 19.0)));
        int last = int(ceil(clamp(asin(clamp(upper, 0.0, 1.0)) * (76.0 / TAU), 0.0, 19.0)));
        // Orbiting breaks the authored monotone quarter bounds.
        if (rigChanged()) { first = 0; last = 19; }
        for (int leg = 0; leg < 2; leg++) {
            int start = side * 38 + first;
            int stop = side * 38 + last;
            if (leg == 1) {
                start = side * 38 + 38 - last;
                stop = side * 38 + 38 - first;
            }
            vec3 prev = texelFetch(pathTex, ivec2(start, 0), 0).xyz;
            for (int i = start + 1; i <= stop; i++) {
                vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
                vec2 axis = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    vec3 samplePos = mix(prev, next, along);
                    vec2 offset = p - samplePos.xy;
                    float d = length(offset);
                    float f = (float(i - 1) + along) / 76.0;
                    float width = 1.39 * (0.042 + 0.015 * bass) * (1.0 + 0.33 * samplePos.z);
                    if (rigChanged()) { width = max(0.0001, width / rigFov()); }
                    float gap = d - width;
                    float falloff = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                    aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                    float score = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
                    // Make a shared endpoint choose the same tangent on both backends.
                    if (score + 0.000001 < nearest) {
                        nearest = score;
                        radial = d / width;
                        span = width;
                        z = samplePos.z;
                        flow = f;
                        local = offset / width;
                        tangent = axis;
                    }
                }
                prev = next;
            }
        }
    }
    if (radial < 1.93) {
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 5.0 - 8.0 * t));
        float tint = 0.128 * sin(TAU * flow + 3.0 * t) + 0.131 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = bell(12.0 * (local.y + 0.24 * sin(TAU * flow * 9.0 + 4.0 * t)));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.162) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.477) * grain * (1.11 + 1.35 * treble);
        tube += vec3(0.76 * grain * pulseLight);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float currents = sin(TAU * flow * 6.0 - 5.0 * t + 4.0 * bank);
        float silk = bell(currents / (0.24 + polish));
        tube += pigment(0.51) * silk * (0.28 + 0.73 * pulseLight);
        tube += vec3(0.43 * silk * front);
        tube *= 0.23 + 0.38 * front + 0.21 * silk;
        tube += pigment(-0.09) * 0.98 * silk * pulseLight;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }
    // The halo integrates over arc length, so it remains continuous across joints.
    col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;


    col = crystalBed(col, vista + vec2(0.0, 1.13), t, 0.061, 2.75, 0.63);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / 0.85, windowUV.y), 3.3, 2.9) * vec2(0.85, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / 0.85, windowUV.y), 3.3, 4.35) * vec2(0.85, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
