@group(0) @binding(0) var<uniform> resolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> phase: f32;
@group(0) @binding(4) var<uniform> bass: f32;
@group(0) @binding(5) var<uniform> mid: f32;
@group(0) @binding(6) var<uniform> treble: f32;
@group(0) @binding(7) var<uniform> hue: f32;
@group(0) @binding(8) var<uniform> glow: f32;

@group(0) @binding(10) var pathTex: texture_2d<f32>;
@group(0) @binding(11) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(12) var<uniform> viewTanHalfFov: f32;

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

fn bell(x: f32) -> f32 {
    return 1.0 / (1.0 + x * x);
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

// Signed profile of a rounded band with a moving reflection and two cut edges.
fn enamel(d: f32, width: f32, tint: f32, light: f32) -> vec3f {
    var v: f32 = d / width;
    var aa: f32 = max(fwidth(v), 0.001);
    var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, abs(v));
    var sheen: f32 = ridge(cos(3.6 * v + light)) + 0.22 * ridge(cos(11.0 * v - light));
    var metal: vec3f = pigment(tint + 0.1 * v) * (0.14 + 0.96 * sheen);
    return cover * (metal + vec3f(0.34 * sheen * sheen)) + 0.64 * neon(abs(d) - width, width * 0.065, tint + 0.14);
}

// Integer cell IDs keep the same lights in view when the camera reverses.
fn seedAt(id: vec2f) -> f32 {
    var x: u32 = u32(i32(id.x)) * 1597334677u + u32(i32(id.y)) * 3812015801u;
    x = (x ^ (x >> 16u)) * 2246822519u;
    x = (x ^ (x >> 13u)) * 3266489917u;
    return f32((x ^ (x >> 16u)) & 16777215u) / 16777216.0;
}

fn densityAt(p: vec2f) -> f32 {
    var a: vec2f = floor(p);
    var uv: vec2f = fract(p);
    var u: vec2f = uv * uv * (vec2f(3.0) - 2.0 * uv);
    var b: f32 = mix(seedAt(a), seedAt(a + vec2f(1.0, 0.0)), u.x);
    var c: f32 = mix(seedAt(a + vec2f(0.0, 1.0)), seedAt(a + vec2f(1.0)), u.x);
    return mix(b, c, u.y);
}

fn vaporAt(p: vec2f) -> f32 {
    var q: vec2f = p;
    var density: f32 = 0.0;
    var scale: f32 = 0.53;
    for (var j: i32 = 0; j < 5; j++) {
        density += scale * densityAt(q);
        q = vec2f(q.x * 1.72 + q.y * 1.15, q.y * 1.72 - q.x * 1.15) + vec2f(17.87, 8.21);
        scale *= 0.51;
    }
    return density;
}

// Glints remain inside their cells. The two planes share a camera and drift at different depths.
fn pinlights(uv: vec2f, scale: f32, t: f32, tint: f32, defocus: f32) -> vec3f {
    var q: vec2f = uv * scale;
    var id: vec2f = floor(q);
    var depth: f32 = seedAt(id);
    var orbit: f32 = TAU * seedAt(id + vec2f(11.0, 27.0));
    var center: vec2f = vec2f(0.17) + 0.66 * vec2f(seedAt(id + vec2f(97.0, 0.0)), seedAt(id - vec2f(23.0, 79.0)));
    var wind: vec2f = vec2f(cos(orbit + t), sin(orbit + 2.0 * t));
    var delta: vec2f = fract(q) - center - 0.076 * wind;
    var d: f32 = length(delta);
    var dotSize: f32 = 0.013 + 0.012 * depth;
    var aperture: f32 = max(dotSize + defocus * depth, 1.23 * scale / (resolution.y * zoom));
    var normalized: f32 = d / aperture;
    var transmission: f32 = dotSize / aperture;
    var glint: f32 = 0.36 + 0.64 * ridge(cos(orbit - 2.0 * t));
    var brightness: f32 = 8.0 * depth * depth * depth * glint * transmission * transmission;
    var light: f32 = bell(normalized) * (1.0 - smoothstep(0.035, 0.092, d));
    var rays: f32 = bell(110.0 * delta.x) + bell(110.0 * delta.y);
    light += 0.092 * rays * bell(21.0 * d) * smoothstep(0.8, 1.0, depth);
    return (pigment(tint + 0.21 * depth) + vec3f(0.32)) * light * brightness;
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
    var viewDepth: f32 = 1.0-smoothstep(2.94,4.72,depth);
    var reflection: vec3f = reflect(r,n);
    var panel: f32 = bell(13.0*(reflection.y+0.32*reflection.x-0.23));
    var edge: f32 = 1.0-clamp(dot(-r,n),0.0,1.0);
    alloy *= 0.49+0.93*viewDepth;
    alloy += (pigment(tint+0.188)+vec3f(0.19))*(0.87*panel+0.43*edge*edge)*(0.41+viewDepth);
    var mask: f32 = 1.0-smoothstep(-0.005,0.005,h-width);
    return mix(base,alloy*(0.71+0.28*cos(az*3.0+t)),mask)+pigment(tint)*0.36*bell(22.0*(h-width));
}
// The spherical surface bends a pair of moving furnace lights into a caustic.
fn glassMotes(view: vec2f, t: f32, tint: f32) -> vec3f {
    var result: vec3f = vec3f(0.0);
    for (var j: i32 = 0; j < 2; j++) {
        var layer: f32 = f32(j);
        var count: f32 = 3.0+2.0*layer;
        var density: f32 = 4.91-2.83*layer;
        var glassWindow: vec2f = view;
        if (rigChanged()) { glassWindow = rigLayerUV(view, 3.3, 6.3 - 3.0 * layer); }
        var v: vec2f = rot(glassWindow, 3.41)*density+vec2f(0.47*sin(t+layer),count*t/TAU);
        var id: vec2f = vec2f(floor(v.x),floor(0.01+fract(floor(v.y)/count)*count));
        var r: f32 = seedAt(id);
        var q: f32 = seedAt(id-vec2f(3.0,23.0));
        var orbit: f32 = 2.0*t+6.28*r;
        var center: vec2f = vec2f(0.24+0.52*q,0.24+0.52*r)+0.083*vec2f(sin(orbit),cos(orbit));
        var delta: vec2f = fract(v)-center;
        var radius: f32 = 0.021+0.043*q*q+0.013*cos(orbit);
        var span: f32 = 1.7*density/(resolution.y*zoom);
        var d: f32 = length(delta);
        var edge: f32 = 1.0-smoothstep(radius-span,radius+span,d);
        if (edge>0.0) {
            var xy: vec2f = delta/max(d,radius);
            var front: f32 = sqrt(max(0.0,1.0-dot(xy,xy)));
            var normal: vec3f = vec3f(xy,front);
            var light: vec3f = normalize(vec3f(-0.72,0.68+0.17*sin(orbit),0.71));
            var bent: vec3f = refract(vec3f(0.0,0.0,-1.0),normal,0.64);
            var caustic: f32 = bell(14.0*(bent.x-bent.y-0.26));
            var glint: f32 = ridge(max(0.0,dot(light,normal)));
            var fresnel: f32 = (1.0-front)*(1.0-front);
            var glass: vec3f = pigment(tint+0.17*r+0.29*bent.y)*(0.12+1.78*fresnel+1.43*caustic);
            glass += vec3f(3.14*glint*glint+0.37*caustic);
            result += glass*edge*(0.24+1.63*ridge(cos(orbit))+0.33*treble)*q*q;
        }
    }
    return result;
}
@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    var p: vec2f = (2.0 * position.xy - resolution) / (resolution.y * zoom);
    var t: f32 = TAU * fract(time + phase);
    var col: vec3f = vec3f(0.0);
    var vista: vec2f = p;
    var windowUV: vec2f = p;

    // Turbulent flame tongues and diffraction on the moving corona.
    var drift: vec2f = vec2f(0.42 * cos(2.0 * t), 0.058 * sin(3.0 * t));
    p -= drift;
    var sun: f32 = length(p);
    var wind: f32 = atan2(p.y, p.x + 0.000001);
    var flare: f32 = ridge(cos(4.0 * t));
    var fire: f32 = 0.125 * sin(7.0 * wind + 3.4 * sun - 4.0 * t) + 0.061 * sin(11.0 * wind - 7.0 * sun + 3.0 * t);
    var corona: f32 = sun - 0.78 - fire - 0.116 * sin(4.0 * t);
    var rays: f32 = ridge(cos(19.0 * wind + 6.0 * fire + 3.0 * t));
    var limb: f32 = 0.158 + 0.055 * flare + 0.017 * sin(7.0 * wind + 4.0 * t);
    var solar: f32 = 1.0 - smoothstep(limb - 0.021, limb + 0.018, sun);
    col = pigment(-0.27) * (0.093 + 0.21 * bell(3.0 * corona));
    col += pigment(-0.038) * (0.19 + 0.66 * rays) * bell(2.4 * corona);
    col += pigment(0.069) * (1.21 + 0.72 * glow) * bell(5.0 * sun) + vec3f(1.91 * solar);
    col += enamel(sun - limb, 0.019, 0.049, 4.0 * t + 7.0 * p.x);
    col += pigment(0.106) * (0.084 + 0.87 * flare) * bell(28.0 * (p.y + 0.08 * p.x));
    // The sun is cradled in a rotating solar furnace.
    var day: vec3f = pigment(-0.071) * (0.59 + 0.67 * bell(1.1 * vista.y));
    var cloud: f32 = vaporAt(vec2f(1.88 * vista.x + cos(t), 7.0 * vista.y + sin(t)));
    day += pigment(0.064) * (0.68 + 1.06 * cloud) * bell(1.48 * length(vista - drift));
    // The hot lining is fixed to the cylindrical wall around the moving cage.
    var furnaceRay: vec3f = normalize(vec3f(vista-0.44*drift,-1.46));
    var kilnRange: f32 = 1.92/max(length(furnaceRay.xy),0.068);
    var lining: vec3f = furnaceRay*kilnRange;
    if (rigChanged()) {
        var wallEye: vec3f = vec3f(0.0);
        wallEye = rigOrigin(wallEye, vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0), 3.3);
        furnaceRay = rigDirection(normalize(vec3f(furnaceRay.xy * rigFov(), furnaceRay.z)), vec3f(1.0, 0.0, 0.0), vec3f(0.0, 1.0, 0.0), vec3f(0.0, 0.0, -1.0));
        var aWall: f32 = max(0.0001, dot(furnaceRay.xy, furnaceRay.xy));
        var bWall: f32 = dot(wallEye.xy, furnaceRay.xy);
        var cWall: f32 = dot(wallEye.xy, wallEye.xy) - 1.92 * 1.92;
        kilnRange = max(0.0, sqrt(max(0.0, bWall * bWall - aWall * cWall)) - bWall) / aWall;
        lining = wallEye + furnaceRay * kilnRange;
    }
    var bearing: f32 = atan2(lining.y,lining.x+0.00001)+0.31*sin(t);
    var arc: f32 = abs(fract(bearing*19.0/TAU+0.5)-0.5);
    var rib: f32 = abs(fract(1.13*lining.z+3.0*t/TAU)-0.5);
    var shell: f32 = min(arc,rib);
    var heat: f32 = densityAt(vec2f(4.0*lining.z+sin(2.0*t),8.0*sin(3.0*bearing)));
    var vent: f32 = bell((shell-0.083)*49.0);
    var crucible: vec3f = pigment(-0.071)*(0.049+heat*0.27+0.17*vent);
    crucible += pigment(0.019)*(0.53+treble)*bell(17.0*arc)*(0.24+1.63*heat);
    crucible += vec3f(1.0,0.64,0.35)*bell(55.0*rib)*heat*heat;
    day = mix(day,crucible,smoothstep(0.046,0.43,length(vista))*smoothstep(0.12,1.09,1.4-kilnRange*0.18));
    day = gimbal(day,p,t,0.52+0.22*sin(2.0*t),1.163,-0.047,31.0);
    col = day + 0.64 * col;

    if (rigChanged() || length(p) < 1.39) {
        // Resolve the projected tube once per pixel. Depth breaks ties at crossings.
        var aura: f32 = 0.0;
        var nearest: f32 = 1000.0;
        var radial: f32 = 10.0;
        var span: f32 = 1.0;
        var z: f32 = 0.0;
        var flow: f32 = 0.0;
        var local: vec2f = vec2f(0.0);
        var tangent: vec2f = vec2f(1.0, 0.0);
        var prev: vec3f = textureLoad(pathTex, vec2i(0, 0), 0).xyz;
        for (var i: i32 = 1; i <= 103; i++) {
            var u: f32 = f32(i) / 103.0;
            var next: vec3f = textureLoad(pathTex, vec2i(i, 0), 0).xyz;
            var axis: vec2f = next.xy - prev.xy;
            // Skip spans outside the support of the widest halo.
            var gapToBox: vec2f = abs(p - 0.5 * (next.xy + prev.xy)) - 0.5 * abs(axis);
            if (max(gapToBox.x, gapToBox.y) < 0.313) {
                var along: f32 = clamp(dot(p - prev.xy, axis) / max(dot(axis, axis), 0.000001), 0.0, 1.0);
                var samplePos: vec3f = mix(prev, next, along);
                var offset: vec2f = p - samplePos.xy;
                var d: f32 = length(offset);
                var f: f32 = (f32(i - 1) + along) / 103.0;
                var width: f32 = 1.53 * (0.032 + 0.018 * bass) * (1.0 + 0.49 * samplePos.z);
                if (rigChanged()) { width = max(0.0001, width / rigFov()); }
                var gap: f32 = d - width;
                var falloff: f32 = 1.0 / (1.0 + 75.0 * dot(offset, offset));
                aura += max(0.0, falloff * falloff - 0.0144) * length(axis);
                var score: f32 = gap - 0.071 * (1.0 - smoothstep(-0.014, 0.0, gap)) * max(0.0, 1.11 + samplePos.z);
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
        var pixel: f32 = 2.0 / (resolution.y * zoom);
        var aa: f32 = max(0.018, 0.68 * pixel / span);
        var cover: f32 = 1.0 - smoothstep(1.0 - aa, 1.0 + aa, radial);
        var front: f32 = sqrt(max(0.0, 1.0 - radial * radial));
        var key: f32 = max(0.0, 0.76 * front + dot(local, vec2f(-0.35 + 0.146 * sin(3.0 * t), 0.51)));
        var specular: f32 = ridge(min(1.0, key));
        var pulseLight: f32 = ridge(cos(TAU * flow * 7.0 + 4.0 * t));
        var tint: f32 = 0.039 * sin(TAU * flow + 2.0 * t) + 0.064 * z;
        var weight: f32 = 0.21 + 0.83 * smoothstep(-0.62, 0.46, z);
        var grain: f32 = ridge(cos(TAU * flow * 14.0 + 8.0 * t + front));
        var edge: f32 = bell((radial - 0.9) / max(aa, 0.086));
        var tube: vec3f = pigment(tint) * (0.31 + 0.73 * front + 1.07 * specular);
        tube += pigment(tint + 0.083) * (0.47 + 1.4 * treble) * pulseLight;
        tube += vec3f(1.38 * specular * specular + 0.74 * pulseLight * front);
        tube += pigment(-0.089) * (0.62 + 1.66 * grain) * (0.35 + flare);
        tube += vec3f(0.94 * grain * front + 0.43 * pulseLight);
        var bank: f32 = dot(local, vec2f(-tangent.y, tangent.x)) / max(length(tangent), 0.0001);
        var polish: f32 = max(0.058, 0.74 * pixel / span);
        var ribbon: f32 = bell((bank + 0.46 + 0.18 * sin(4.0 * t + 3.0 * z)) / polish);
        var lip: f32 = bell((bank - 0.71) / (0.67 * polish));
        tube *= 0.33 + 0.36 * front + 0.16 * specular;
        tube += vec3f(1.45 * ribbon * (0.27 + 0.94 * specular) + 0.46 * lip);
        tube += pigment(tint + 0.147) * (0.77 * lip + 0.37 * edge);
        var sparks: f32 = ridge(cos(TAU * flow * 28.0 + 2.4 * bank + 5.0 * t));
        tube += pigment(0.028) * (0.35 + 1.85 * flare) * sparks;
        tube += vec3f(0.83 * sparks * front);
        tube *= 0.13 + 0.26 * grain + 0.4 * sparks;
        tube += pigment(-0.046) * 0.47 * lip;
        col = mix(col, weight * tube, cover);
        col += weight * pigment(tint + 0.061) * (0.35 + 0.68 * glow) * edge * (1.0 - smoothstep(1.0, 1.92, radial));
        // The halo integrates over arc length, so it remains continuous across joints.
        col += pigment(0.14 + 0.086 * sin(3.0 * t + 3.0 * p.x)) * (0.13 + 0.69 * glow) * aura;
        col += pigment(tint) * (0.12 + 0.29 * glow) * (0.17 + 0.89 * pulseLight) * (1.0 - smoothstep(0.93, 1.84, radial));
    }

    var sparks: vec3f = glassMotes(vista, t, 0.041);
    col += sparks*(0.43+0.82*heat);

    // Defocus increases as the nearest motes sweep across the focal plane.
    var nearWindow: vec2f = windowUV;
    if (rigChanged()) { nearWindow = rigLayerUV(windowUV, 3.3, 2.9); }
    var farWindow: vec2f = windowUV;
    if (rigChanged()) { farWindow = rigLayerUV(windowUV, 3.3, 4.35); }
    var flowUV: vec2f = nearWindow + vec2f(0.57 * sin(t), 0.26 * cos(t));
    var motes: f32 = 0.46 + 0.64 * treble + 0.53 * smoothstep(0.25, 0.91, abs(nearWindow.y));
    col += motes * pinlights(flowUV, 3.8, t, 0.18, 0.041);
    col += (0.32 + 0.43 * glow) * pinlights(rot(farWindow + vec2f(0.57 * sin(t), 0.26 * cos(t)), -0.61), 10.0, t, -0.09, 0.012);
    col *= 0.66;

    // Carry linear light and coverage separately until the final resolve.
    return vec4f(clamp(col, vec3f(0.0), vec3f(128.0)), 1.0);
}
