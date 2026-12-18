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

// Signed profile of a rounded band with a moving reflection and two cut edges.
vec3 enamel(float d, float width, float tint, float light) {
    float v = d / width;
    float aa = max(fwidth(v), 0.001);
    float cover = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    float sheen = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    vec3 metal = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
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

// Intersect a tilted circular rail in its own moving frame.
vec3 gimbal(vec3 base, vec2 p, float t, float tilt, float radius, float tint, float count) {
    vec2 roll = rot(p, 0.41 * sin(t) + 0.15);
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
    float width = 0.082+0.021*bass;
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
    float viewDepth = 1.0-smoothstep(2.94,4.72,depth);
    vec3 reflection = reflect(r,n);
    float panel = bell(13.0*(reflection.y+0.32*reflection.x-0.23));
    float edge = 1.0-clamp(dot(-r,n),0.0,1.0);
    alloy *= 0.49+0.93*viewDepth;
    alloy += (pigment(tint+0.188)+vec3(0.19))*(0.87*panel+0.43*edge*edge)*(0.41+viewDepth);
    float mask = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.71+0.28*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
}
// The spherical surface bends a pair of moving furnace lights into a caustic.
vec3 glassMotes(vec2 view, float t, float tint) {
    vec3 result = vec3(0.0);
    for (int j = 0; j < 2; j++) {
        float layer = float(j);
        float count = 3.0+2.0*layer;
        float density = 4.91-2.83*layer;
        vec2 glassWindow = view;
        if (rigChanged()) { glassWindow = rigLayerUV(view, 3.3, 6.3 - 3.0 * layer); }
        vec2 v = rot(glassWindow, 3.41)*density+vec2(0.47*sin(t+layer),count*t/TAU);
        vec2 id = vec2(floor(v.x),floor(0.01+fract(floor(v.y)/count)*count));
        float r = seedAt(id);
        float q = seedAt(id-vec2(3.0,23.0));
        float orbit = 2.0*t+6.28*r;
        vec2 center = vec2(0.24+0.52*q,0.24+0.52*r)+0.083*vec2(sin(orbit),cos(orbit));
        vec2 delta = fract(v)-center;
        float radius = 0.021+0.043*q*q+0.013*cos(orbit);
        float span = 1.7*density/(resolution.y*zoom);
        float d = length(delta);
        float edge = 1.0-smoothstep(radius-span,radius+span,d);
        if (edge>0.0) {
            vec2 xy = delta/max(d,radius);
            float front = sqrt(max(0.0,1.0-dot(xy,xy)));
            vec3 normal = vec3(xy,front);
            vec3 light = normalize(vec3(-0.72,0.68+0.17*sin(orbit),0.71));
            vec3 bent = refract(vec3(0.0,0.0,-1.0),normal,0.64);
            float caustic = bell(14.0*(bent.x-bent.y-0.26));
            float glint = ridge(max(0.0,dot(light,normal)));
            float fresnel = (1.0-front)*(1.0-front);
            vec3 glass = pigment(tint+0.17*r+0.29*bent.y)*(0.12+1.78*fresnel+1.43*caustic);
            glass += vec3(3.14*glint*glint+0.37*caustic);
            result += glass*edge*(0.24+1.63*ridge(cos(orbit))+0.33*treble)*q*q;
        }
    }
    return result;
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);
    vec2 vista = p;
    vec2 windowUV = p;

    // Turbulent flame tongues and diffraction on the moving corona.
    vec2 drift = vec2(0.42 * cos(2.0 * t), 0.058 * sin(3.0 * t));
    p -= drift;
    float sun = length(p);
    float wind = atan(p.y, p.x + 0.000001);
    float flare = ridge(cos(4.0 * t));
    float fire = 0.125 * sin(7.0 * wind + 3.4 * sun - 4.0 * t) + 0.061 * sin(11.0 * wind - 7.0 * sun + 3.0 * t);
    float corona = sun - 0.78 - fire - 0.116 * sin(4.0 * t);
    float rays = ridge(cos(19.0 * wind + 6.0 * fire + 3.0 * t));
    float limb = 0.158 + 0.055 * flare + 0.017 * sin(7.0 * wind + 4.0 * t);
    float solar = 1.0 - smoothstep(limb - 0.021, limb + 0.018, sun);
    col = pigment(-0.27) * (0.093 + 0.21 * bell(3.0 * corona));
    col += pigment(-0.038) * (0.19 + 0.66 * rays) * bell(2.4 * corona);
    col += pigment(0.069) * (1.21 + 0.72 * glow) * bell(5.0 * sun) + vec3(1.91 * solar);
    col += enamel(sun - limb, 0.019, 0.049, 4.0 * t + 7.0 * p.x);
    col += pigment(0.106) * (0.084 + 0.87 * flare) * bell(28.0 * (p.y + 0.08 * p.x));
    // The sun is cradled in a rotating solar furnace.
    vec3 day = pigment(-0.071) * (0.59 + 0.67 * bell(1.1 * vista.y));
    float cloud = vaporAt(vec2(1.88 * vista.x + cos(t), 7.0 * vista.y + sin(t)));
    day += pigment(0.064) * (0.68 + 1.06 * cloud) * bell(1.48 * length(vista - drift));
    // The hot lining is fixed to the cylindrical wall around the moving cage.
    vec3 furnaceRay = normalize(vec3(vista-0.44*drift,-1.46));
    float kilnRange = 1.92/max(length(furnaceRay.xy),0.068);
    vec3 lining = furnaceRay*kilnRange;
    if (rigChanged()) {
        vec3 wallEye = vec3(0.0);
        wallEye = rigOrigin(wallEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0), 3.3);
        furnaceRay = rigDirection(normalize(vec3(furnaceRay.xy * rigFov(), furnaceRay.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, -1.0));
        float aWall = max(0.0001, dot(furnaceRay.xy, furnaceRay.xy));
        float bWall = dot(wallEye.xy, furnaceRay.xy);
        float cWall = dot(wallEye.xy, wallEye.xy) - 1.92 * 1.92;
        kilnRange = max(0.0, sqrt(max(0.0, bWall * bWall - aWall * cWall)) - bWall) / aWall;
        lining = wallEye + furnaceRay * kilnRange;
    }
    float bearing = atan(lining.y,lining.x+0.00001)+0.31*sin(t);
    float arc = abs(fract(bearing*19.0/TAU+0.5)-0.5);
    float rib = abs(fract(1.13*lining.z+3.0*t/TAU)-0.5);
    float shell = min(arc,rib);
    float heat = densityAt(vec2(4.0*lining.z+sin(2.0*t),8.0*sin(3.0*bearing)));
    float vent = bell((shell-0.083)*49.0);
    vec3 crucible = pigment(-0.071)*(0.049+heat*0.27+0.17*vent);
    crucible += pigment(0.019)*(0.53+treble)*bell(17.0*arc)*(0.24+1.63*heat);
    crucible += vec3(1.0,0.64,0.35)*bell(55.0*rib)*heat*heat;
    day = mix(day,crucible,smoothstep(0.046,0.43,length(vista))*smoothstep(0.12,1.09,1.4-kilnRange*0.18));
    day = gimbal(day,p,t,0.52+0.22*sin(2.0*t),1.163,-0.047,31.0);
    col = day + 0.64 * col;

    if (rigChanged() || length(p) < 1.39) {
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
        for (int i = 1; i <= 103; i++) {
            float u = float(i) / 103.0;
            vec3 next = texelFetch(pathTex, ivec2(i, 0), 0).xyz;
            vec2 axis = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            vec2 gapToBox = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                float along = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                vec3 samplePos = mix(prev, next, along);
                vec2 offset = p - samplePos.xy;
                float d = length(offset);
                float f = (float(i - 1) + along) / 103.0;
                float width = 1.53 * (0.032 + 0.018 * bass) * (1.0 + 0.49 * samplePos.z);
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
        float pulseLight = ridge(cos(TAU * flow * 7.0 + 4.0 * t));
        float tint = 0.039 * sin(TAU * flow + 2.0 * t) + 0.064 * z;
        float weight = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        float grain = ridge(cos(TAU * flow * 14.0 + 8.0 * t + front));
        float edge = bell((radial - 0.9) / max(aa, 0.086));
        vec3 tube = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.083) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(-0.089) * (0.62 + 1.66 * grain) * (0.35 + flare);
        tube += vec3(0.94 * grain * front + 0.43 * pulseLight);
        float bank = dot(local, vec2(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        float polish = max(0.058, 0.74 * pixel / span);
        float ribbon = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        float lip = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        float sparks = ridge(cos(TAU * flow * 28.0 + 2.4 * bank + 5.0 * t));
        tube += pigment(0.028) * (0.35 + 1.85 * flare) * sparks;
        tube += vec3(0.83 * sparks * front);
        tube *= 0.13 + 0.26 * grain + 0.4 * sparks;
        tube += pigment(-0.046) * 0.47 * lip;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    vec3 sparks = glassMotes(vista, t, 0.041);
    col += sparks*(0.43+0.82*heat);

    // Defocus increases as the nearest motes sweep across the focal plane.
    vec2 nearWindow = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.3, 2.9); }
    vec2 farWindow = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.3, 4.35); }
    vec2 flowUV = nearWindow + vec2(0.57 * sin(t), 0.26 * cos(t));
    float motes = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
