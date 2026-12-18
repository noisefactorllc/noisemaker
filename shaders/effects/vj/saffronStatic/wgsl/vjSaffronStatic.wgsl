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
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);

    // Gather the cloth toward a moving pinch. The outer hems peel back at different rates.
    var eye: vec2f = rot(p, 0.347 + 0.238 * sin(2.0 * t));
    var ray: f32 = bell(4.2 * (eye.y - 0.31 * sin(2.2 * eye.x - 2.0 * t)));
    col = pigment(-0.114) * (0.041 + 0.272 * ray);
    col += pigment(0.482) * 0.145 * bell(2.3 * length(p + vec2f(0.58, 0.0)));
    var sunCenter: vec2f = vec2f(0.269*cos(t),0.151+0.082*sin(2.0*t));
    var sky: vec2f = eye-sunCenter;
    var gold: vec3f = pigment(0.047)+vec3f(0.36,0.208,0.056);
    var rd: vec3f = normalize(vec3f(eye,3.0));
    var rayEye: vec3f = vec3f(0.0);
    if (rigChanged()) {
        rayEye = rigOrigin(rayEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0), 3.0);
        rd = rigDirection(normalize(vec3f(rd.xy * rigFov(), rd.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, 1.0));
    }
    var key: vec3f = normalize(vec3f(-0.61,0.61,-0.36+0.27*cos(t)));
    var axis: vec3f = vec3f(cos(t),0.0,sin(t));
    var flank: vec3f = vec3f(-sin(t)*sin(2.0*t),cos(2.0*t),cos(t)*sin(2.0*t));
    var extent: vec3f = vec3f(0.396,0.32+0.046*bass,0.36);
    var sunPos: vec3f = vec3f(sunCenter, 3.0);
    if (rigChanged()) { sunPos -= rayEye; }
    var gem: vec4f = ovalHit(rd,sunPos,axis,flank,extent);
    col += gold*(0.092+0.42*bell(2.1*sky.y)+1.1*bell(9.1*(length(sky)-0.34)));
    if (gem.w<90.0) {
        var normal: vec3f = ovalNormal(gem.xyz,axis,flank,extent);
        var seam: f32 = bell(17.0*sin(15.0*gem.y+2.3*sin(6.0*gem.z+2.0*t)));
        var spark: f32 = ridge(cos(15.0*gem.x+7.0*gem.z));
        col = glazeSurface(gold*(0.62+0.52*spark),normal,rd,key,seam);
        col += (gold+vec3f(0.41))*seam*(1.61+treble);
    }
    for (var i: i32 = 0; i < 5; i++) {
        var k: f32 = f32(i);
        var side: f32 = cos(k * TAU * 0.5);
        var z: f32 = k * 0.25;
        var clock: f32 = 2.0 * t + 1.53 * k;
        var planeUV: vec2f = eye*(1.12-0.26*z)/(1.0+0.33*sin(clock)*eye.x/sqrt(1.0+eye.x*eye.x));
        var q: vec2f = rot(planeUV,0.21*sin(clock)+0.17*mid*side);
        var x: f32 = q.x * (1.13 - 0.39 * z) + 0.33 * cos(clock - 0.4 * q.y);
        var pinch: f32 = bell(1.91 * (x - 0.61 * cos(2.0 * t - z)));
        var width: f32 = 0.338 - 0.14 * pinch + 0.133 * bass + 0.058 * sin(4.2 * x + clock);
        var arc: f32 = (0.138 + 0.29 * z) * sin(2.37 * x + clock) + 0.078 * cos(5.0 * x - 3.0 * t);
        var parting: f32 = 0.43 * bell(1.34 * (x - sunCenter.x));
        var y: f32 = (q.y - arc + side * (0.408 + 0.49 * z + parting)) / width;
        var d: f32 = abs(y) - 1.0;
        var pleat: f32 = 6.6 * y + 0.94 * sin(x * 2.77 - 3.0 * t + k) + 0.37 * cos(5.0 * y + clock);
        var trough: f32 = pulse(pleat);
        var foldLight: f32 = pulse(pleat + 0.71 * cos(clock + x));
        var sheen: f32 = ridge(cos(pleat - 0.74 + 0.44 * sin(3.0 * t + k + x)));
        var fiber: f32 = 94.0 * y + 2.3 * cos(4.0 * x - clock);
        var yarn: f32 = (0.5 + 0.5 * sin(fiber)) * (1.0 - smoothstep(1.1, 3.4, fwidth(fiber)));
        var shuttle: f32 = ridge(cos(3.74 * x + 0.19 * y - 4.0 * t));
        var stitch: f32 = bell(9.2 * cell(11.6 * x + 0.4 * y - 2.0 * t / TAU));
        var edge: f32 = bell(36.0 * (d + 0.087));
        var silk: vec3f = pigment(-0.089 + 0.101 * foldLight + 0.039 * z) * (0.25 + 1.08 * trough);
        silk *= 0.39 + 0.22 * yarn + 0.51 * foldLight;
        silk += (pigment(0.056) + vec3f(0.38, 0.27, 0.16)) * sheen * (0.24 + 0.91 * shuttle);
        silk += vec3f(0.72, 0.82, 0.91) * edge * (0.32 + (0.81 + treble) * stitch);
        var motif: f32 = abs(cell(2.6 * x)) + abs(abs(y) - 0.62) * 0.69;
        var embroidery: f32 = bell((motif - 0.227) * 57.0) + 0.48 * bell((motif - 0.143) * 43.0);
        silk += gold * embroidery * (0.29 + 0.41 * foldLight);
        var dome: f32 = sqrt(max(0.0,1.0-y*y));
        var twist: vec3f = normalize(vec3f(0.49*cos(2.37*x+clock),y+0.51*sin(pleat),-0.13-dome));
        silk *= 0.46+0.2*z+0.67*max(0.0,dot(key,twist));
        silk += gold*0.71*bell(21.0*(reflect(rd,twist).y-0.52));
        var cover: f32 = 1.0 - smoothstep(-0.012, 0.012, d);
        col *= 0.38 + 0.62 * smoothstep(0.0, 0.25, d);
        col = mix(col, silk * (0.62 + 0.38 * z), cover);
        col += neon(d, 0.009, 0.476) * (0.117 + 0.44 * shuttle);
    }

    // Flecks in the foreground drift at a different speed from the surface.
    for (var j: i32 = 0; j < 3; j++) {
        var depth: f32 = 1.0 + f32(j);
        var fleckWindow: vec2f = eye;
        if (rigChanged()) { fleckWindow = rigLayerUV(eye, 3.0, 1.85 + depth); }
        var stream: vec2f = fleckWindow + vec2f(0.39 * sin(t + depth), 0.16 * cos(2.0 * t + depth));
        var grid: vec2f = stream * (3.17 * depth);
        var tile: vec3f = vec3f(floor(grid), depth);
        var seed: vec3f = fract(tile * vec3f(0.28, 0.51, 0.63) + vec3f(0.28, 0.59, 0.13));
        seed = fract((seed.xzy + seed.zxy) * (seed.xyz + vec3f(3.43, 5.91, 11.7)));
        var fleck: vec2f = fract(grid) - vec2f(0.21) - 0.58 * seed.xy;
        var size: f32 = 0.017 + 0.026 * seed.z;
        var blur: f32 = 0.43 * length(fwidth(grid)) + 0.026 / depth;
        var distanceToFleck: f32 = length(fleck * vec2f(0.53, 1.39)) / (size + blur);
        var dust: f32 = (1.0 - smoothstep(0.44, 1.25, distanceToFleck)) * size / (size + blur);
        var twinkle: f32 = 0.18 + 0.82 * ridge(cos(3.0 * t + 17.0 * seed.x));
        col += (pigment(0.062) + vec3f(0.46)) * dust * smoothstep(0.47, 0.95, seed.z) * twinkle * 1.25;
    }
    col *= 0.37 + 0.72 * bell(0.58 * length(p));

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
