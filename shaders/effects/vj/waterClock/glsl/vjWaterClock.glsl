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

float pulse(float t) {
    return 0.5 + 0.5 * cos(t);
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

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
vec4 ovalHit(vec3 rayDir, vec3 center, vec3 axis, vec3 flank, vec3 radii) {
    vec3 up = cross(axis,flank);
    vec3 o = -vec3(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    vec3 d = vec3(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    float inv = 1.0/dot(d,d);
    float closeT = -dot(o,d)*inv;
    vec3 foot = o+closeT*d;
    float delta = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4(0.0,0.0,0.0,99.0);
    }
    float nearT = closeT-sqrt(delta*inv);
    return vec4(o+d*nearT,nearT);
}

vec3 ovalNormal(vec3 localPos, vec3 axis, vec3 flank, vec3 radii) {
    vec3 v = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

vec3 glazeSurface(vec3 tint, vec3 n, vec3 rayDir, vec3 key, float grain) {
    vec3 view = reflect(rayDir,n);
    float rim = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    float lamp = ridge(max(dot(view,key),0.0));
    float panel = bell(21.0*(view.y+0.29*view.x-0.43));
    vec3 enamelLight = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3(1.4*lamp*lamp*lamp+0.181*panel);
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
    float mask = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.57+0.41*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
}
void main() {
    vec2 p = (2.0 * gl_FragCoord.xy - resolution) / (resolution.y * zoom);
    float t = TAU * fract(time + phase);
    vec3 col = vec3(0.0);

    vec2 eye = rot(p * 1.12, t + 0.29 * sin(2.0 * t));
    float swing = 0.57 * cos(3.0 * t);
    vec2 bob = vec2(swing, 0.13 * cos(6.0 * t));
    vec2 v = eye - bob;
    float distanceToBob = length(v);
    float wave = 17.2 * distanceToBob - 5.0 * t;
    float ripple = (0.077 + 0.039 * bass) * sin(wave) * bell(1.52 * distanceToBob);
    vec2 lens = eye + v * ripple;
    vec2 flow = lens + vec2(0.098 * cos(4.7 * lens.y + 2.0 * t), 0.105 * sin(4.8 * lens.x - 2.0 * t));
    float caustic = sin(4.1 * flow.x) + cos(4.3 * flow.y) + 0.48 * sin(flow.x * 8.0 - t);
    col = pigment(0.177) * (0.14 + 0.39 * bell(5.1 * caustic));
    col += pigment(0.039) * (0.11 + 0.17 * pulse(5.4 * flow.y + t));
    vec3 brass = pigment(0.65)+vec3(0.22,0.088,0.03);
    vec2 dial = p+0.54*v*ripple;
    col = gimbal(col,dial,t,0.71+0.25*cos(3.0*t),1.13,0.65,60.0);
    col = gimbal(col,rot(dial,-0.72),-t,-0.43+0.4*cos(2.0*t),0.65,0.71,12.0);
    for (int i = 0; i < 2; i++) {
        float side = 1.0 - 2.0 * float(i);
        vec2 q = flow - vec2(side * (0.49 + 0.167 * sin(2.0 * t)), 0.071 * side * cos(3.0 * t));
        q = rot(q, 0.21 * sin(4.0 * length(q) - t)) + vec2(q.y * 0.144 * mid, 0.0);
        float r = length(q) / (0.744 + 0.061 * bass);
        float dome = sqrt(max(0.0, 1.0 - r * r));
        float mask = 1.0 - smoothstep(0.983, 1.016, r);
        float reflected = 2.0 * dome * (0.63 * q.x + side * 0.74 * q.y);
        float highlight = bell(23.0 * (reflected - 0.36 + 0.12 * sin(2.0 * t)));
        float rings = cell(3.24 * dome - 3.0 * t / TAU);
        float tick = cell(16.0 * dot(q, vec2(sin(t), cos(t))));
        vec3 pool = pigment(0.128 + 0.075 * side + 0.068 * dome) * (0.21 + 0.34 * pulse(8.0 * r - 3.0 * t));
        pool += vec3(0.42, 0.74, 0.99) * (0.75 * highlight + 0.25 * bell(9.1 * rings));
        pool += pigment(0.646) * bell(24.0 * (r - 0.91)) * bell(11.0 * tick) * (0.71 + treble);
        col = mix(col, 0.67 * col + 0.73 * pool, mask);
        col += neon(r - 1.0, 0.008, 0.037) * (0.37 + 0.32 * highlight);
        col += neon(r - 0.687, 0.004, 0.694) * (0.26 + 0.27 * treble);
    }
    col += pigment(0.091) * ridge(cos(wave)) * bell(2.3 * distanceToBob) * 0.69;
    vec3 rd = normalize(vec3(eye,3.0));
    vec3 rayEye = vec3(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3(rd.xy * rigFov(), rd.z)), vec3(1.0, 0.0, 0.0), vec3(0.0, 1.0, 0.0), vec3(0.0, 0.0, 1.0));
    }
    vec3 key = normalize(vec3(-0.43,0.51,-0.49));
    vec3 axis = vec3(cos(3.0*t),0.0,sin(3.0*t));
    vec3 flank = vec3(0.0,1.0,0.0);
    vec3 extent = vec3(0.157,0.149+0.026*bass,0.165);
    vec3 beadPos = vec3(bob,3.0)*(0.94+0.16*sin(3.0*t));
    if (rigChanged()) { beadPos -= rayEye; }
    vec4 bead = ovalHit(rd,beadPos,axis,flank,extent);
    col += brass*0.54*bell(15.0*(distanceToBob-0.142));
    if (bead.w<90.0) {
        vec3 n = ovalNormal(bead.xyz,axis,flank,extent);
        float fluting = bell(9.0*sin(7.0*bead.x+4.0*bead.z));
        col = glazeSurface(brass,n,rd,key,fluting)+pigment(0.07)*fluting*(0.86+treble);
    }
    // Flecks in the foreground drift at a different speed from the surface.
    for (int j = 0; j < 3; j++) {
        float depth = 1.0 + float(j);
        vec2 fleckWindow = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 3.0, 1.85 + depth); }
        vec2 stream = fleckWindow + 0.17 * vec2(cos(t + depth), sin(2.0 * t + depth));
        vec2 grid = stream * (3.17 * depth);
        vec3 tile = vec3(floor(grid), depth);
        vec3 seed = fract(tile * vec3(0.28, 0.51, 0.63) + vec3(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3(3.43, 5.91, 11.7)));
        vec2 fleck = fract(grid) - vec2(0.21) - 0.58 * seed.xy;
        float size = 0.024 + 0.043 * seed.z;
        float blur = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        float distanceToFleck = length(fleck) / (size + blur);
        float dust = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        float hull = bell(6.8 * (distanceToFleck - 0.813));
        float internalGlint = bell(4.9 * length(fleck / (size + blur) - vec2(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        float twinkle = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.068) + vec3(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.94;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    fragColor = vec4(clamp(col, vec3(0.0), vec3(128.0)), 1.0);
}
