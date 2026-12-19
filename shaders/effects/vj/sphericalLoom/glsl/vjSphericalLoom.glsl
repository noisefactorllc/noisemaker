#version 300 es
precision highp float;
precision highp sampler2D;

uniform vec2 resolution;
uniform float time;
uniform float zoom;
uniform float phase;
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

// Intersect a tilted circular rail in its own moving frame.
vec3 gimbal(vec3 base, vec2 p, float t, float tilt, float radius, float tint, float count) {
    vec2 roll = rot(p, 0.17 * sin(t) + 0.15);
    vec3 o = vec3(0.0,rot(vec2(0.0,3.8),tilt));
    vec3 r = normalize(vec3(roll.x,rot(vec2(roll.y,-3.8),tilt)));
    if (rigChanged()) {
        vec3 ringRight = vec3(1.0, 0.0, 0.0);
        vec3 ringUp = vec3(0.0, cos(tilt), sin(tilt));
        vec3 ringForward = -normalize(o);
        o = rigOrigin(o, ringRight, ringUp, ringForward, 3.8);
        r = rigDirection(normalize(r * rigFov() + ringForward * dot(r, ringForward) * (1.0 - rigFov())), ringRight, ringUp, ringForward);
    }
    float depth = -o.z/min(-0.16,r.z);
    vec3 hit = o+r*depth;
    float width = 0.082+0.021*0.18;
    for (int i = 0; i < 3; i++) {
        vec2 axis = hit.xy/max(length(hit.xy),0.00001);
        depth = dot(vec3(axis*radius,0.0)-o,r);
        hit = o+r*depth;
    }
    float a = atan(hit.y,hit.x+0.000001)+t;
    float row = fract(count*a/TAU+0.5)-0.5;
    float notch = smoothstep(0.34,0.44,abs(row));
    width *= 1.08-0.49*notch;
    float h = length(vec2(length(hit.xy)-radius,hit.z));
    float offset = sqrt(max(0.0,width*width-h*h));
    hit -= offset*r;
    vec3 axis = vec3(hit.xy/max(length(hit.xy),0.00001),0.0);
    vec3 n = (hit-axis*radius)/width;
    float az = atan(hit.y,hit.x+0.000001)+t;
    float u = fract(count*az/TAU+0.5)-0.5;
    float crown = 1.0-smoothstep(0.28,0.37,abs(u));
    float spiral = atan(n.z,dot(n,axis)+0.00001);
    float inlay = bell(10.0*sin(spiral*5.0+az*count));
    float lit = max(0.0,dot(n,normalize(vec3(-0.62,0.86,0.61))));
    float spec = ridge(clamp(dot(n,normalize(vec3(0.24,0.44,0.88))),0.0,1.0));
    vec3 alloy = pigment(tint)*(0.13+0.82*lit+0.79*inlay)*(0.21+0.79*crown);
    alloy += (vec3(0.49)+pigment(tint+0.09))*(spec*spec+0.91*bell(24.0*u)*crown);
    float mask = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.57+0.41*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
}

void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    vec2 drift = vec2(0.39 * sin(2.0 * t), 0.061 * cos(3.0 * t));
    p = rot(p - drift, 0.38 * sin(2.0 * t));
    vec2 sky = p + 0.62 * drift;
    float tide = sky.y - 0.33 * sky.x + 0.14 * cos(4.0 * sky.x - 2.0 * t);
    float ring = length(p);
    float globe = ring - 0.829;
    float gate = 1.0 - smoothstep(-0.021, 0.027, globe);
    float layer = sqrt(max(0.0, 0.674 - dot(p, p)));
    float weft = sin(16.0 * p.x + 6.4 * layer + 4.0 * t) + sin(16.0 * p.y - 6.4 * layer - 3.0 * t);
    float curve = ridge(cos(9.0 * tide + 3.0 * t));
    col = pigment(0.344) * (0.069 + 0.253 * bell(1.68 * tide) + 0.137 * curve);
    col += pigment(0.093) * (0.141 + 0.35 * bell(4.94 * weft)) * gate;
    col += pigment(-0.119) * (0.71 + 0.34 * glow) * bell(17.0 * globe);
    for (int j = 0; j < 5; j++) {
        float h = (float(j) - 2.0) * (0.229 + 0.065 * 0.18 + 0.055 * sin(4.0 * t));
        vec2 latitudeArc = vec2(p.x, (p.y - h) * (3.43 + 1.09 * sin(3.0 * t)));
        float stitch = length(latitudeArc) - sqrt(0.673 - h * h);
        col += neon(stitch, 0.011, 0.17 + 0.36 * h) * (0.11 + 0.49 * smoothstep(0.0, 0.2, -latitudeArc.y));
    }
    // Atlas markings move across an orrery with a dark side and a visible terminator.
    float ocean = vaporAt(3.3 * p + vec2(1.8 * layer + cos(t - 1.23 * layer), 0.66 * sin(2.0 * t + 0.67 * layer + 1.23 * p.x)));
    float land = smoothstep(0.48, 0.54, ocean);
    float night = smoothstep(-0.42, 0.21, -p.x + 0.3 * p.y - 0.36 * layer);
    vec2 lightsUV = 31.0 * (p + vec2(0.076 * layer, 0.044 * cos(t)));
    float lights = bell(9.4 * length(fract(lightsUV) - vec2(0.5))) * smoothstep(0.33, 0.74, seedAt(floor(lightsUV)));
    vec3 earth = pigment(-0.14) * land * (0.16 + 0.79 * night);
    earth += pigment(0.25) * (0.042 + night * 0.28) * (1.0 - land);
    earth += pigment(-0.26) * lights * land * (1.0 - night) * 2.07;
    vec2 cloudWindow = windowUV;
    if (rigChanged()) { cloudWindow = rigLayerUV(windowUV, 3.3, 54.0); }
    vec2 starWindow = windowUV;
    if (rigChanged()) { starWindow = rigLayerUV(windowUV, 3.3, 11.0); }
    vec3 galleryLight = nebula(rot(cloudWindow, 1.41), t, 0.26, rot(starWindow, 1.41));
    galleryLight = gimbal(galleryLight,vista-0.41*drift,-t,0.72+0.21*sin(t),1.39,-0.221,38.0);
    galleryLight = tessellate(galleryLight, vista + vec2(0.0, 0.54), t, 0.061, drift.x);
    col = mix(galleryLight, earth, gate) + col * 0.58;

    if (rigChanged() || length(p) < 1.26) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        float aura = 0.0;
        float nearest = 1000.0;
        float radial = 10.0;
        float span = 1.0;
        float z = 0.0;
        float flow = 0.0;
        vec2 local = vec2(0.0);
        vec2 tangent = vec2(1.0, 0.0);
        vec3 prev = texelFetch(pathTex, ivec2(0, 0), 0).xyz;
        for (int i = 1; i <= 108; i++) {
            float u = float(i) / 108.0;
            vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 108.0;
                float width = 1.25 * (0.036 + 0.014 * 0.18) * (1.0 + 0.36 * samplePos.z);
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
        float pixel = 2.0 / (resolution.y * zoom);
        float aa = max(0.018, 0.68 * pixel / span);
        float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        float front = sqrt(max(0.0, 1.0 - radial * radial));
        float key = max(0.0, 0.76 * front + dot(local, vec2(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        float specular = ridge(min(1.0, key));
        float pulseLight = ridge(cos(TAU * flow * 5.0 - 6.0 * t));
        float tint = 0.102 * sin(TAU * flow * 2.0 + 2.0 * t) + 0.073 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 27.0 + 4.0 * t - front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.19) * (0.47 + 1.4 * 0.16) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(0.546) * (0.42 + 1.87 * grain) * (0.27 + front);
        tube += vec3(0.49 * pulseLight * grain);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float loopThread = bell((bank - 0.55 * sin(TAU * flow * 20.0 + 3.0 * t)) / polish);
        tube += pigment(0.49) * (0.49 + 1.17 * pulseLight) * loopThread;
        tube += vec3(0.49 * loopThread * lip);
        tube *= 0.31 + 0.47 * grain;
        tube += pigment(-0.211) * (0.43 + 1.12 * pulseLight) * loopThread;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    // The lower meridian passes in front of the globe.
    vec2 meridian = rot(vista-drift,0.19*cos(t));
    vec3 rail = gimbal(col,meridian,2.0*t,0.86+0.14*0.24,1.02,-0.227,24.0);
    col = mix(col,rail,smoothstep(-0.054,0.084,-meridian.y));
    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.3, 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.3, 4.35); }
    vec2 flowUV = nearWindow + vec2(0.23 * sin(t - 1.71 * nearWindow.y), 0.19 + 0.07 * cos(2.0 * t));
    float motes = 0.46 + 0.64 * 0.16 + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.0, 0.26), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
