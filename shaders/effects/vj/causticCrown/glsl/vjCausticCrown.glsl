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

float segment(vec2 v, vec2 a, vec2 b) {
    vec2 axis = b - a;
    float h = clamp(dot(v - a, axis) / max(0.000001, dot(axis, axis)), 0.0, 1.0);
    return length(v - a - h * axis);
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

// Each bay cuts the same sight line through successive vaults.
vec3 arcade(vec3 sky, vec2 uv, float t, float tint, float density) {
    vec2 ray = vec2(uv.x * density,uv.y * 0.584);
    vec2 eye = vec2(0.093 * cos(t),0.037 * sin(t * 2.0));
    float eyeZ = 0.0;
    if (rigChanged()) {
        vec3 arcadeEye = rigOrigin(vec3(eye, 0.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 1.0);
        vec3 arcadeRay = rigDirection(vec3(ray * rigFov(), 1.0), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
        if (arcadeRay.z < 0.001) { return sky; }
        eyeZ = arcadeEye.z;
        eye = arcadeEye.xy;
        ray = arcadeRay.xy / arcadeRay.z;
    }
    vec3 color = sky;
    float optical = 1.0 + 0.126 * cos(2.0 * t);
    for (int bay = 0; bay < 4; bay++) {
        float layer = 3.0 - float(bay);
        float z = optical * (0.57 + 0.411 * layer + 0.112 * layer * layer);
        if (rigChanged()) {
            z -= eyeZ;
            if (z <= 0.0) { continue; }
        }
        float skew = 0.17 * sin(t + 0.34);
        float scale = 1.0 / max(0.41,1.0 + skew * ray.x);
        vec2 hit = eye + ray * z * scale;
        float id = floor(hit.x + 0.5);
        vec2 front = vec2(hit.x - id,hit.y - 0.139);
        vec2 rear = front + vec2(ray.x + skew,ray.y) * 0.136 * scale;
        float aperture = length(vec2(front.x,max(0.0,front.y))) - 0.386;
        float soffit = length(vec2(rear.x,max(0.0,rear.y))) - 0.386;
        float wall = max(aperture,soffit);
        if (wall < -0.023) { continue; }
        float k = clamp(-aperture / max(0.0001,soffit - aperture),0.0,1.0);
        vec2 at = mix(front,rear,k);
        float depth = smoothstep(0.0,0.011,-aperture);
        float rib = atan(max(0.0,at.y),at.x + 0.000001) * 34.0 / TAU;
        float pillar = (0.5 - abs(front.x)) / 0.114;
        float dome = sqrt(max(0.0,1.0 - pillar * pillar));
        float shaft = 1.0 - smoothstep(-0.077,0.043,front.y);
        vec3 below = normalize(vec3(-at.x,-max(0.0,at.y),-0.011));
        vec3 outside = normalize(vec3(-sign(front.x) * pillar,0.01,-dome));
        vec3 normal = mix(mix(vec3(0.0,0.0,-1.0),outside,shaft),below,depth);
        float spark = ridge(cos(t * 2.0 + id * 4.13 + 0.73 * layer));
        vec3 key = normalize(vec3(-0.79 * (2.0 * smoothstep(-0.42, 0.42, hit.x) - 1.0) + 0.39 * sin(t),-0.43,-0.42));
        float incidence = max(0.0,dot(normal,key));
        float arch = min(abs(aperture),abs(aperture - 0.061));
        float grout = bell(11.0 * sin(3.14159 * rib)) * (1.0 - shaft);
        float rings = bell(23.0 * sin(19.0 * at.y + 0.24 * dome)) * shaft;
        float flute = ridge(cos(29.0 * pillar + 4.1 * dome)) * shaft;
        float grain = seedAt(floor(73.0 * at) + vec2(id,layer));
        float marble = 0.5 + 0.5 * sin(at.y * 39.0 + 2.21 * sin(22.7 * at.x + 0.373 * grain));
        float flash = ridge(dot(normal,normalize(key - normalize(vec3(ray,1.0)))));
        vec3 stone = pigment(tint - 0.052 * layer) * (0.046 + 0.33 * incidence + 0.14 * rings + 0.147 * flute) * (0.66 + 0.26 * marble + 0.21 * grain);
        stone *= 1.0 - 0.39 * grout - depth * 0.41 * k;
        stone += pigment(tint + 0.117) * (0.37 + 0.71 * spark + 0.37 * grout) * bell(94.0 * arch);
        stone += (vec3(0.36) + pigment(tint)) * (depth * bell(18.0 * (k - 0.773)) * (0.31 + spark) + 0.54 * flash * flash);
        float lamp = length(front - vec2(0.0,0.418));
        float boss = length(vec2(0.071 * sin(3.14159 * rib),aperture - 0.033));
        stone += pigment(0.067) * (0.47 + 1.37 * spark) * bell(146.0 * boss) * (1.0 - shaft);
        float fog = 1.0 / (1.0 + 0.31 * layer * layer);
        float aa = max(0.002,1.03 * z / (zoom * resolution.y));
        float cover = smoothstep(-aa,aa,wall);
        color = mix(color,mix(0.71 * sky,stone,fog),cover);
        color += pigment(0.137) * (0.67 + 2.17 * spark) * bell(47.1 * lamp) * fog;
    }
    return color;
}

// Foreshortened ripples interrupt the pillars of light at the waterline.
vec3 inlet(vec3 sky, vec2 view, float t, float tint, float lamp) {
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
    surface += vec3(0.67 * lampPath * caustic) + sky * (0.44 + 0.17 * chop);
    return mix(sky, surface, smoothstep(0.0, 0.077, sea)) + pigment(tint) * 0.31 * bell(26.0 * view.y);
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;
    windowUV.x = windowUV.x * 1.41;

    p = rot(p - vec2(0.178 * sin(2.0 * t), -0.041), 0.138 * sin(3.0 * t));
    float rip = 0.019 * sin(49.0 * p.y - 5.0 * t + 3.0 * p.x);
    float pool = length(vec2(p.x + rip, (p.y + 0.614) * 3.41));
    float wake = ridge(cos(16.0 * pool - 7.0 * t));
    float beam = cos(9.0 * p.x + 0.82 * sin(5.0 * p.x + 3.0 * t) + 2.74 * p.y);
    float palace = smoothstep(-0.81, 0.37, p.y) * bell(0.98 * p.x);
    col = pigment(-0.426) * (0.091 + palace * (0.31 + 0.36 * ridge(beam)));
    col += pigment(0.056) * (0.27 + 1.02 * wake) * bell(4.9 * (pool - 0.84));
    col += pigment(-0.109) * (0.15 + 0.41 * glow) * bell(3.7 * p.y) * bell(p.x);
    for (int j = 0; j < 7; j++) {
        float post = (TAU * float(j) + 4.0 * t) / 7.0;
        vec3 root = texelFetch(pathTex, ivec2(85 + j, 0), 0).xyz;
        vec3 tip = texelFetch(pathTex, ivec2(85 + j, 1), 0).xyz;
        float flare = ridge(cos(3.0 * post + 3.0 * t));
        vec2 jewel = mix(root.xy, tip.xy, 0.49 + 0.39 * cos(4.0 * t + post));
        col += (0.51 + 0.43 * tip.z) * neon(segment(p, root.xy, tip.xy), 0.026, -0.181);
        col += (0.6 + 0.41 * tip.z) * neon(length(p - jewel), 0.032, -0.51);
        col += (0.82 + 0.48 * tip.z + flare) * neon(length(p - tip.xy) - 0.042, 0.01, -0.078);
    }
    // A flooded throne room catches the reflected light of the jewels.
    vec2 temple = vista + vec2(0.071 * sin(t),0.37);
    float reflectionY = abs(temple.y);
    float distortion = smoothstep(0.0,0.18,-temple.y);
    temple = vec2(temple.x + distortion * 0.071 * sin(77.0 * temple.y - 5.0 * t),reflectionY - 0.251);
    float halo = length(vista - vec2(-0.51, 0.28));
    vec3 throne = pigment(0.48) * (0.16 + 0.96 * palace);
    throne += pigment(0.017) * (0.91 * bell(2.52 * halo) + 1.61 * (1.0 - smoothstep(0.176, 0.186, halo)));
    throne = arcade(throne, temple, t, -0.183, 0.89);
    throne = inlet(throne, vista + vec2(0.0, 0.37), t, -0.042, 0.28 * sin(3.0 * t));
    col = 0.94 * col + throne;

    if (rigChanged() || abs(p.x) < 1.67) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        float aura = 0.0;
        float nearest = 1000.0;
        float radial = 10.0;
        float span = 1.0;
        float z = 0.0;
        float flow = 0.0;
        vec2 local = vec2(0.0);
        vec2 tangent = vec2(1.0, 0.0);
        float strand = 0.0;
        for (int j = 0; j < 2; j++) {
            float side = float(j);
            vec3 prev = texelFetch(pathTex, ivec2(0, j), 0).xyz;
            int steps = 46 + 38 * j;
            for (int i = 1; i <= steps; i++) {
                float u = float(i) / float(steps);
                vec3 next = texelFetch(pathTex, ivec2(i, j), 0).xyz;
                vec2 axis = next.xy - prev.xy;
                // Skip spans outside the support of the widest halo.
                vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
                if (max(gapToBox.x, gapToBox.y) < 0.313) {
                    float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                    vec3 samplePos = mix(prev, next, along);
                    vec2 offset = p - samplePos.xy;
                    float d = length(offset);
                    float f = (float(i - 1) + along) / float(steps);
                    float width = 1.67 * (0.038 + 0.011 * bass) * (1.0 + 0.38 * samplePos.z) * (1.27 - side * 0.44);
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
                        strand = side;
                    }
                }
                prev = next;
            }
        }
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 7.0 - 4.0 * t + 0.5 * TAU * strand));
        float tint = -0.046 + 0.074 * strand + 0.044 * sin(TAU * flow + t) + 0.052 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 14.0 - 8.0 * t + 1.08 * front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.066) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.53) * (0.18 + 1.11 * grain) * (1.0 - strand);
        tube += vec3(1.46 * grain * specular);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float jewels = ridge(cos(TAU * flow * 7.0 - 4.0 * t));
        float gold = bell((bank + 0.33 * cos(TAU * flow * 14.0 - 8.0 * t)) / polish);
        tube += pigment(0.044) * gold * (0.41 + 1.47 * jewels);
        tube += vec3(1.63 * jewels * front * strand);
        tube *= 0.37 + 0.41 * jewels + 0.26 * gold;
        tube += pigment(-0.084) * (0.42 + 0.83 * jewels) * lip;
        tube += pigment(-0.046) * (0.25 + 0.63 * ribbon) * front;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    float rail = abs(vista.y + 0.96 - 0.24 * abs(vista.x));
    col += pigment(0.023) * 0.67 * bell(112.0 * rail) * smoothstep(0.82, 1.43, abs(vista.x));

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(vec2(windowUV.x / 1.41, windowUV.y), 3.3, 2.9) * vec2(1.41, 1.0); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(vec2(windowUV.x / 1.41, windowUV.y), 3.3, 4.35) * vec2(1.41, 1.0); }
    vec2 flowUV = nearWindow + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
