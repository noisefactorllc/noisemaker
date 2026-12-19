@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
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

// Smooth lattice field. Integer corner products stay inside exact f32 range.
fn grit(p: vec2f) -> f32 {
    var base: vec2f = floor(p);
    var f: vec2f = fract(p);
    f = f * f * (vec2f(3.0) - 2.0 * f);
    var u: vec4f = vec4f(base.x) + vec4f(0.0, 1.0, 0.0, 1.0);
    var v: vec4f = vec4f(base.y) + vec4f(0.0, 0.0, 1.0, 1.0);
    u -= 251.0 * floor(u / 251.0);
    v -= 241.0 * floor(v / 241.0);
    var z: vec4f = (u + vec4f(57.0)) * (v + vec4f(83.0)) + u * u + v * v;
    z -= 257.0 * floor(z / 257.0);
    z = fract(z * z / 263.0);
    return mix(mix(z.x, z.y, f.x), mix(z.z, z.w, f.x), f.y);
}

fn relief(p: vec2f) -> f32 {
    var q: vec2f = vec2f(1.69 * p.x - 1.34 * p.y, 1.34 * p.x + 1.69 * p.y);
    return 0.56 * grit(p) + 0.29 * grit(q) + 0.15 * grit(5.17 * p);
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

// Intersect all three pairs of slab faces in local coordinates.
fn plankHit(o: vec3f, d: vec3f, b: vec3f) -> vec4f {
    var inv: vec3f = (2.0*step(vec3f(0.0),d)-vec3f(1.0))/max(vec3f(0.00001),abs(d));
    var nearPlane: vec3f = -o*inv-b*abs(inv);
    var farPlane: vec3f = -o*inv+b*abs(inv);
    var nearT: f32 = max(max(nearPlane.x,nearPlane.y),nearPlane.z);
    var farT: f32 = min(min(farPlane.x,farPlane.y),farPlane.z);
    if (nearT<0.0 || nearT>farT) {
        return vec4f(0.0,0.0,0.0,99.0);
    }
    return vec4f((o+d*nearT)/b,nearT);
}
fn bevelNormal(localPoint: vec3f) -> vec3f {
    var w: vec3f = smoothstep(vec3f(0.93),vec3f(1.0),abs(localPoint));
    return sign(localPoint)*w/max(length(w),0.00001);
}
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var moon: vec2f = p - vec2f(0.143 * sin(t), 0.29 + 0.162 * cos(2.0 * t));
    var r: f32 = length(moon);
    var radius: f32 = 0.41 + 0.066 * 0.18f;
    col = pigment(0.08) * (0.14 * bell(4.0 * r) + 0.21 * bell(3.0 * (p.y + 0.22)));
    var skyWindow: vec2f = p;
    if (rigChanged()) { skyWindow = rigLayerUV(p, 3.0, 52.0); }
    var stars: vec2f = rot(skyWindow, 0.12 * sin(t)) * 13.0;
    var center: vec2f = floor(stars);
    var seed: vec2f = fract(center * vec2f(0.1317, 0.0931));
    seed += vec2f(dot(seed, seed.yx + vec2f(19.19)));
    var flicker: f32 = 19.0 * fract((seed.x + seed.y) * seed.y);
    var star: f32 = length(fract(stars) - vec2f(0.5) - 0.36 * sin(vec2f(flicker, 3.1 * flicker)));
    col += vec3f(bell(star * 23.0) * ridge(sin(13.0 * flicker - 3.0 * t)) * (0.27 + 0.72 * 0.16f));

    var tide: f32 = p.y + 0.17 - 0.06 * 0.18f;
    var cirrus: f32 = sin(9.0 * tide + 2.0 * p.x + t) + 0.47 * sin(13.0 * p.x + 8.0 * tide - 3.0 * t);
    col += pigment(0.129) * (0.64 + 0.28 * cirrus) * bell(4.1 * (r - radius));
    var sight: vec3f = normalize(vec3f(moon,3.0));
    var skyEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        skyEye = rigOrigin(skyEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        sight = rigDirection(normalize(vec3f(sight.xy * rigFov(), sight.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var pitch: f32 = 0.31*sin(2.0*t)+0.19*0.24f;
    var tilt: f32 = 0.43 * sin(t) + 0.141 * sin(3.0 * t);
    var axis: vec3f = vec3f(cos(tilt),0.0,sin(tilt));
    var flank: vec3f = vec3f(-sin(tilt)*sin(pitch),cos(pitch),cos(tilt)*sin(pitch));
    var starHit: vec4f = ovalHit(sight,vec3f(0.0,0.0,3.0) - skyEye,axis,flank,vec3f(radius));
    if (starHit.w<90.0) {
        var n: vec3f = ovalNormal(starHit.xyz,axis,flank,vec3f(radius));
        var layer: f32 = abs(cell(3.44*starHit.y-4.0*t/TAU+0.092*starHit.z));
        var fuse: f32 = 1.0-smoothstep(0.31-0.11*0.24f,0.412,layer);
        var tint: vec3f = pigment(0.17*starHit.y+0.081);
        col = glazeSurface(tint,n,sight,normalize(vec3f(0.64,0.47,-0.39)),starHit.x)*fuse;
        col += tint*(0.18+0.78*fuse)+vec3f(0.94,0.52,0.11)*bell(19.0*(layer-0.31));
    }
    // Wind shears the high cirrus across a slower band of luminous haze.
    var windPos: vec2f = p + vec2f(0.38 * sin(t), 0.052 * cos(2.0 * t));
    var stratus: vec2f = vec2f(1.8 * windPos.x + 0.42 * windPos.y, 14.1 * windPos.y + 0.12 * sin(4.3 * windPos.x + t));
    var vapour: f32 = relief(stratus + vec2f(0.42 * sin(t + 0.36 * stratus.y), 0.12 * cos(2.0 * t - 0.27 * stratus.x)));
    var wisps: f32 = relief(stratus * vec2f(3.76, 3.18) + vec2f(vapour, 3.9 * vapour));
    var billows: f32 = 0.72 * vapour + 0.28 * wisps;
    var threadLight: f32 = bell(16.1 * (billows - 0.553)) * smoothstep(0.314, 0.75, vapour);
    var lightReach: f32 = bell(length(moon) * 1.33);
    var thinAir: f32 = bell(2.29 * (windPos.y - 0.186));
    var coldSky: vec3f = mix(pigment(0.711), vec3f(0.96, 0.94, 0.93), 0.096);
    var sunlit: vec3f = mix(pigment(0.157), vec3f(1.0, 0.94, 0.84), 0.13);
    col += coldSky * (0.061 + 0.41 * billows + 0.151 * wisps) * (0.19 + thinAir);
    col += sunlit * (0.13 + 0.831 * threadLight + 0.319 * wisps) * (0.37 + 1.38 * lightReach) * thinAir;
    var h: f32 = -tide;
    var z: f32 = 1.0 / (0.21 + max(0.0, h));
    var seaX: f32 = p.x * z;
    var wave: f32 = (0.014 + 0.014 * 0.16f) * sin(16.0 * seaX + 6.0 * z + 4.0 * t) + 0.041 * sin(5.0 * seaX + z - 4.0 * t + 1.17 * sin(t - 2.91 * seaX + 3.06 * z));
    wave += 0.031 * sin(18.0 * z + 7.0 * t + 0.81 * sin(13.0 * seaX + 2.0 * t));
    var ripple: f32 = cell((z + wave) * 3.77 + 8.0 * t / TAU);
    var mask: f32 = bell((moon.x + wave) * (2.1 + 0.51 * z));
    var sea: vec3f = (0.047 + mask * 0.89) * neon(ripple, 0.048 + 0.017 * 0.16f, 0.054 * sin(z + t));
    sea += pigment(-0.23) * (0.09 + 0.28 * pulse(12.0 * z + 7.0 * t)) * bell(h * 2.0);
    var imageY: f32 = h * 1.16 + wave - 0.46 + 0.06 * 0.18f - 0.162 * cos(2.0 * t);
    var reflected: f32 = length(vec2f(moon.x + 3.1 * wave, imageY)) - radius;
    var stripe: f32 = cell(8.5 * imageY - 4.0 * t / TAU);
    sea += (0.26 + 1.18 * pulse(TAU * stripe)) * pigment(0.34 * imageY + 0.064) * (1.0 - smoothstep(-0.096, 0.12, reflected));
    var rippled: vec2f = vec2f(p.x * z, z * 2.51) + vec2f(0.24 * cos(t - 1.86 * z), 0.72 * sin(2.0 * t - 1.93 * p.x));
    var surface: f32 = relief(rippled * vec2f(5.8, 9.1) + vec2f(wave * 4.93));
    var foam: f32 = bell(17.21 * (surface - 0.621)) * bell(3.83 * ripple);
    sea *= 0.37 + 1.13 * surface;
    sea += mix(coldSky, sunlit, mask) * (surface * 0.24 + foam * (0.71 + 1.31 * mask));
    sea += sunlit * (0.53 + 0.67 * mask) * bell(11.38 * h) * (0.261 + 1.08 * wisps);
    col = mix(col, sea, smoothstep(-0.004, 0.005, h));
    col += neon(h, 0.002, 0.1) * 0.48;

    var bankRay: vec3f = normalize(vec3f(abs(p.x),tide,1.41));
    var bankOrigin: vec3f = vec3f(sign(p.x)*0.079*sin(2.0*t),0.06,0.36+0.15*cos(t));
    var bankSide: f32 = sign(p.x);
    if (rigChanged()) {
        bankSide = 2.0 * step(0.0, p.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
        bankOrigin = rigOrigin(bankOrigin, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        bankRay = rigDirection(normalize(vec3f(bankRay.xy * rigFov(), bankRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
        bankSide = 2.0 * step(0.0, bankRay.x) - 1.0;
        bankRay.x *= bankSide;
        bankOrigin.x *= bankSide;
    }
    var nearest: f32 = 90.0;
    var localHit: vec3f = vec3f(0.0);
    var normalHit: vec3f = vec3f(0.0);
    var tintHit: f32 = 0.0;
    for (var i: i32 = 0; i < 19; i++) {
        var j: f32 = f32(i);
        var u: f32 = 0.5+0.5*sin(4.31*j+2.4*bankSide);
        var v: f32 = 0.5+0.5*cos(j*1.86+u*1.98);
        var az: f32 = j*0.71+0.21*cos(t);
        var lean: f32 = -0.32+0.69*v+0.15*sin(2.0*t+j+1.11*sin(t-1.63*j));
        var sizeY: f32 = 0.24+0.75*u;
        var halfSize: vec3f = vec3f(0.193+0.26*v,sizeY,0.341);
        var anchor: vec3f = vec3f(1.49+0.76*v+0.014*j,-0.89+sizeY*0.88+0.05*sin(2.0*t+j),1.04+0.299*j);
        var base: vec3f = bankOrigin-anchor;
        var o: vec3f = vec3f(rot(base.xy,lean),base.z);
        var d: vec3f = vec3f(rot(bankRay.xy,lean),bankRay.z);
        var oa: vec2f = rot(o.xz,az);
        var da: vec2f = rot(d.xz,az);
        var hit: vec4f = plankHit(vec3f(oa.x,o.y,oa.y),vec3f(da.x,d.y,da.y),halfSize);
        if (hit.w<nearest) {
            nearest = hit.w;
            localHit = hit.xyz;
            tintHit = u;
            var face: vec3f = bevelNormal(hit.xyz);
            var flatN: vec2f = rot(face.xz,-az);
            normalHit = vec3f(rot(vec2f(flatN.x,face.y),-lean),flatN.y);
        }
    }
    if (nearest<89.0) {
        var world: vec3f = bankRay*nearest+bankOrigin;
        var uv: vec2f = vec2f(world.x+0.61*world.z,world.y);
        var rock: f32 = relief(uv*vec2f(7.3,17.0));
        var nDotL: f32 = max(0.0,dot(normalHit,normalize(vec3f(-0.73,0.68,0.47))));
        var shade: f32 = 0.19+0.81*smoothstep(-0.99,0.71,world.y);
        var view: vec3f = reflect(bankRay,normalHit);
        var rimGlow: f32 = bell(13.0*(view.y+0.32*view.x-0.26));
        var chip: f32 = bell(27.0*(rock-0.57));
        var flake: f32 = smoothstep(0.34,0.67,rock+0.42*normalHit.y);
        var block: vec3f = coldSky*(0.32+0.63*rock+0.87*nDotL);
        block += sunlit*(0.12+1.87*rimGlow+1.46*flake*nDotL)+vec3f(0.51)*chip;
        block += pigment(0.571)*(0.28+0.16f)*bell(11.0*(world.y+0.58));
        col = mix(block*shade,0.56*sunlit+0.32*coldSky,0.67*smoothstep(2.1,7.41,nearest));
    }

    col *= 0.73;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
