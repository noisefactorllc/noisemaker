@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;
@group(0) @binding(9) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(10) var<uniform> viewTanHalfFov: f32;

// Apply the program view relative to the animated shot. Leave its original
// camera and lens arithmetic intact when the program view is at rest.
fn rigChanged() -> bool {
    return any(viewMatrix[3].xyz != vec3f(0.0, 0.0, -5.0)) ||
        any(viewMatrix[0].xyz != vec3f(1.0, 0.0, 0.0)) ||
        any(viewMatrix[1].xyz != vec3f(0.0, 1.0, 0.0)) ||
        any(viewMatrix[2].xyz != vec3f(0.0, 0.0, 1.0)) ||
        viewTanHalfFov != 0.5773502691896258;
}

fn rigFov() -> f32 {
    return viewTanHalfFov / 0.5773502691896258;
}

fn rigOrigin(eye: vec3f, right: vec3f, up: vec3f, ahead: vec3f, focusDistance: f32) -> vec3f {
    let offset = -viewMatrix[3].xyz;
    let position = vec3f(dot(viewMatrix[0].xyz, offset), dot(viewMatrix[1].xyz, offset), dot(viewMatrix[2].xyz, offset));
    let shift = right * position.x + up * position.y - ahead * (position.z - 5.0);
    return eye + shift * (focusDistance / 5.0);
}

fn rigDirection(ray: vec3f, right: vec3f, up: vec3f, ahead: vec3f) -> vec3f {
    let localRay = vec3f(dot(ray, right), dot(ray, up), -dot(ray, ahead));
    let worldRay = vec3f(dot(viewMatrix[0].xyz, localRay), dot(viewMatrix[1].xyz, localRay), dot(viewMatrix[2].xyz, localRay));
    return right * worldRay.x + up * worldRay.y - ahead * worldRay.z;
}

// Cast the program view into a layer at its authored distance from the rest eye.
// Bound the slope at grazing angles and keep the image upright through a dolly.
fn rigLayerUV(film: vec2f, lens: f32, depth: f32) -> vec2f {
    var right: vec3f = vec3f(1.0, 0.0, 0.0);
    var up: vec3f = vec3f(0.0, 1.0, 0.0);
    var ahead: vec3f = vec3f(0.0, 0.0, -1.0);
    var eye: vec3f = rigOrigin(vec3f(0.0), right, up, ahead, 5.0);
    var ray: vec3f = rigDirection(vec3f(film * rigFov(), -lens), right, up, ahead);
    var slope: f32 = lens / max(-ray.z, 0.12 * length(ray));
    return eye.xy * (lens / depth) + ray.xy * slope * max(0.12, 1.0 + eye.z / depth);
}


const TAU: f32 = 6.28318530718;

fn rot(v: vec2f, a: f32) -> vec2f {
    return cos(a) * v + sin(a) * vec2f(-v.y, v.x);
}

fn angleOf(v: vec2f) -> f32 {
    return atan2(v.y, v.x + 0.000001);
}

fn cell(x: f32) -> f32 {
    return fract(x + 0.5) - 0.5;
}

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
}

fn pulse(t: f32) -> f32 {
    return 0.5 + 0.5 * cos(t);
}

fn ridge(x: f32) -> f32 {
    var v: f32 = max(0.0, x);
    var v2: f32 = v * v;
    return v2 * v2 * v2;
}

fn pigment(tint: f32) -> vec3f {
    var dye: vec3f = vec3f(0.5) + 0.5 * cos(TAU * (vec3f(hue + tint) + vec3f(0.0, 0.67, 0.33)));
    return dye * dye + vec3f(0.016, 0.008, 0.028);
}

// Pixel footprint controls the core. The wider optical halo stays in field units.
fn neon(d: f32, width: f32, tint: f32) -> vec3f {
    var span: f32 = max(width, 0.55 * fwidth(d));
    var core: f32 = bell(d / span) * (width / span);
    var halo: f32 = bell(d / (span + 4.0 * width)) * (width / span);
    return pigment(tint) * (1.95 * core + 0.55 * glow * halo) + vec3f(0.55 * core * core);
}

// Ray parameter and local coordinates on the nearest face of an oriented ellipsoid.
fn ovalHit(rayDir: vec3f, center: vec3f, axis: vec3f, flank: vec3f, radii: vec3f) -> vec4f {
    var up: vec3f = cross(axis,flank);
    var o: vec3f = -vec3f(dot(center,axis),dot(center,flank),dot(center,up))/radii;
    var d: vec3f = vec3f(dot(rayDir,axis),dot(rayDir,flank),dot(rayDir,up))/radii;
    var inv: f32 = 1.0/dot(d,d);
    var closeT: f32 = -dot(o,d)*inv;
    var foot: vec3f = o+closeT*d;
    var delta: f32 = 1.0-dot(foot,foot);
    if (delta <= 0.0) {
        return vec4f(0.0,0.0,0.0,99.0);
    }
    var nearT: f32 = closeT-sqrt(delta*inv);
    return vec4f(o+d*nearT,nearT);
}

fn ovalNormal(localPos: vec3f, axis: vec3f, flank: vec3f, radii: vec3f) -> vec3f {
    var v: vec3f = localPos/radii;
    return normalize(axis*v.x+flank*v.y+cross(axis,flank)*v.z);
}

fn glazeSurface(tint: vec3f, n: vec3f, rayDir: vec3f, key: vec3f, grain: f32) -> vec3f {
    var view: vec3f = reflect(rayDir,n);
    var rim: f32 = 1.0-clamp(-dot(rayDir,n),0.0,1.0);
    var lamp: f32 = ridge(max(dot(view,key),0.0));
    var panel: f32 = bell(21.0*(view.y+0.29*view.x-0.43));
    var enamelLight: vec3f = tint*(0.29+0.97*max(0.0,dot(n,key))+0.37*grain);
    enamelLight += (vec3f(0.22)+tint)*(rim*rim*1.27+0.41*panel);
    return enamelLight+vec3f(1.4*lamp*lamp*lamp+0.181*panel);
}

// Intersect a tilted circular rail in its own moving frame.
fn gimbal(base: vec3f, p: vec2f, t: f32, tilt: f32, radius: f32, tint: f32, count: f32) -> vec3f {
    var roll: vec2f = rot(p, 0.41 * sin(t) + 0.15);
    var o: vec3f = vec3f(0.0,rot(vec2f(0.0,3.8),tilt));
    var r: vec3f = normalize(vec3f(roll.x,rot(vec2f(roll.y,-3.8),tilt)));
    if (rigChanged()) {
        var ringRight: vec3f = vec3f(1.0, 0.0, 0.0);
        var ringUp: vec3f = vec3f(0.0, cos(tilt), sin(tilt));
        var ringForward: vec3f = -normalize(o);
        o = rigOrigin(o, ringRight, ringUp, ringForward, 3.8);
        r = rigDirection(normalize(r * rigFov() + ringForward * dot(r, ringForward) * (1.0 - rigFov())), ringRight, ringUp, ringForward);
    }
    var depth: f32 = -o.z/min(-0.16,r.z);
    var hit: vec3f = o+r*depth;
    var width: f32 = 0.082+0.021*bass;
    for (var i: i32 = 0; i < 3; i++) {
        var axis: vec2f = hit.xy/max(length(hit.xy),0.00001);
        depth = dot(vec3f(axis*radius,0.0)-o,r);
        hit = o+r*depth;
    }
    var a: f32 = atan2(hit.y,hit.x+0.000001)+t;
    var row: f32 = fract(count*a/TAU+0.5)-0.5;
    var notch: f32 = smoothstep(0.34,0.44,abs(row));
    width *= 1.08-0.49*notch;
    var h: f32 = length(vec2f(length(hit.xy)-radius,hit.z));
    var offset: f32 = sqrt(max(0.0,width*width-h*h));
    hit -= offset*r;
    var axis: vec3f = vec3f(hit.xy/max(length(hit.xy),0.00001),0.0);
    var n: vec3f = (hit-axis*radius)/width;
    var az: f32 = atan2(hit.y,hit.x+0.000001)+t;
    var u: f32 = fract(count*az/TAU+0.5)-0.5;
    var crown: f32 = 1.0-smoothstep(0.28,0.37,abs(u));
    var spiral: f32 = atan2(n.z,dot(n,axis)+0.00001);
    var inlay: f32 = bell(10.0*sin(spiral*5.0+az*count));
    var lit: f32 = max(0.0,dot(n,normalize(vec3f(-0.62,0.86,0.61))));
    var spec: f32 = ridge(clamp(dot(n,normalize(vec3f(0.24,0.44,0.88))),0.0,1.0));
    var alloy: vec3f = pigment(tint)*(0.13+0.82*lit+0.79*inlay)*(0.21+0.79*crown);
    alloy += (vec3f(0.49)+pigment(tint+0.09))*(spec*spec+0.91*bell(24.0*u)*crown);
    var mask: f32 = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.57+0.41*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
}
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    var eye: vec2f = rot(p * 1.12, t + 0.29 * sin(2.0 * t));
    var swing: f32 = 0.57 * cos(3.0 * t);
    var bob: vec2f = vec2f(swing, 0.13 * cos(6.0 * t));
    var v: vec2f = eye - bob;
    var distanceToBob: f32 = length(v);
    var wave: f32 = 17.2 * distanceToBob - 5.0 * t;
    var ripple: f32 = (0.077 + 0.039 * bass) * sin(wave) * bell(1.52 * distanceToBob);
    var lens: vec2f = eye + v * ripple;
    var flow: vec2f = lens + vec2f(0.098 * cos(4.7 * lens.y + 2.0 * t), 0.105 * sin(4.8 * lens.x - 2.0 * t));
    var caustic: f32 = sin(4.1 * flow.x) + cos(4.3 * flow.y) + 0.48 * sin(flow.x * 8.0 - t);
    col = pigment(0.177) * (0.14 + 0.39 * bell(5.1 * caustic));
    col += pigment(0.039) * (0.11 + 0.17 * pulse(5.4 * flow.y + t));
    var brass: vec3f = pigment(0.65)+vec3f(0.22,0.088,0.03);
    var dial: vec2f = p+0.54*v*ripple;
    col = gimbal(col,dial,t,0.71+0.25*cos(3.0*t),1.13,0.65,60.0);
    col = gimbal(col,rot(dial,-0.72),-t,-0.43+0.4*cos(2.0*t),0.65,0.71,12.0);
    for (var i: i32 = 0; i < 2; i++) {
        var side: f32 = 1.0 - 2.0 * f32(i);
        var q: vec2f = flow - vec2f(side * (0.49 + 0.167 * sin(2.0 * t)), 0.071 * side * cos(3.0 * t));
        q = rot(q, 0.21 * sin(4.0 * length(q) - t)) + vec2f(q.y * 0.144 * mid, 0.0);
        var r: f32 = length(q) / (0.744 + 0.061 * bass);
        var dome: f32 = sqrt(max(0.0, 1.0 - r * r));
        var mask: f32 = 1.0 - smoothstep(0.983, 1.016, r);
        var reflected: f32 = 2.0 * dome * (0.63 * q.x + side * 0.74 * q.y);
        var highlight: f32 = bell(23.0 * (reflected - 0.36 + 0.12 * sin(2.0 * t)));
        var rings: f32 = cell(3.24 * dome - 3.0 * t / TAU);
        var tick: f32 = cell(16.0 * dot(q, vec2f(sin(t), cos(t))));
        var pool: vec3f = pigment(0.128 + 0.075 * side + 0.068 * dome) * (0.21 + 0.34 * pulse(8.0 * r - 3.0 * t));
        pool += vec3f(0.42, 0.74, 0.99) * (0.75 * highlight + 0.25 * bell(9.1 * rings));
        pool += pigment(0.646) * bell(24.0 * (r - 0.91)) * bell(11.0 * tick) * (0.71 + treble);
        col = mix(col, 0.67 * col + 0.73 * pool, mask);
        col += neon(r - 1.0, 0.008, 0.037) * (0.37 + 0.32 * highlight);
        col += neon(r - 0.687, 0.004, 0.694) * (0.26 + 0.27 * treble);
    }
    col += pigment(0.091) * ridge(cos(wave)) * bell(2.3 * distanceToBob) * 0.69;
    var rd: vec3f = normalize(vec3f(eye,3.0));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var key: vec3f = normalize(vec3f(-0.43,0.51,-0.49));
    var axis: vec3f = vec3f(cos(3.0*t),0.0,sin(3.0*t));
    var flank: vec3f = vec3f(0.0,1.0,0.0);
    var extent: vec3f = vec3f(0.157,0.149+0.026*bass,0.165);
    var beadPos: vec3f = vec3f(bob,3.0)*(0.94+0.16*sin(3.0*t));
    if (rigChanged()) { beadPos -= rayEye; }
    var bead: vec4f = ovalHit(rd,beadPos,axis,flank,extent);
    col += brass*0.54*bell(15.0*(distanceToBob-0.142));
    if (bead.w<90.0) {
        var n: vec3f = ovalNormal(bead.xyz,axis,flank,extent);
        var fluting: f32 = bell(9.0*sin(7.0*bead.x+4.0*bead.z));
        col = glazeSurface(brass,n,rd,key,fluting)+pigment(0.07)*fluting*(0.86+treble);
    }
    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var fleckWindow: vec2f = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 3.0, 1.85 + depth); }
        var stream: vec2f = fleckWindow + 0.17 * vec2f(cos(t + depth), sin(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.024 + 0.043 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var hull: f32 = bell(6.8 * (distanceToFleck - 0.813));
        var internalGlint: f32 = bell(4.9 * length(fleck / (size + blur) - vec2f(-0.31, 0.49)));
        dust *= 0.22 + 0.64 * hull + 1.28 * internalGlint;
        var twinkle: f32 = 0.29 + 0.71 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.068) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 0.94;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
