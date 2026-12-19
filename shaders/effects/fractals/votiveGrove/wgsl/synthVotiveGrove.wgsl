const nmExtendedColor: bool = false;

// Extend the highlight shoulder smoothly above diffuse white.
fn nmHighlight(light: vec3f) -> vec3f {
    var excess: vec3f = max(light - vec3f(1.0), vec3f(0.0));
    return sqrt(vec3f(1.0) + excess * (excess / (vec3f(1.0) + excess))) - vec3f(1.0);
}

@group(0) @binding(0) var<uniform> fullResolution: vec2f;
@group(0) @binding(1) var<uniform> time: f32;
@group(0) @binding(2) var<uniform> zoom: f32;
@group(0) @binding(3) var<uniform> rotation: f32;
@group(0) @binding(4) var<uniform> phase: f32;
@group(0) @binding(5) var<uniform> motion: f32;
@group(0) @binding(6) var<uniform> form: f32;
@group(0) @binding(7) var<uniform> spread: f32;
@group(0) @binding(8) var<uniform> detail: f32;
@group(0) @binding(9) var<uniform> lighting: f32;
@group(0) @binding(10) var<uniform> viewMatrix: mat4x4f;
@group(0) @binding(11) var<uniform> viewTanHalfFov: f32;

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


const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn ring(a: vec2f, h: f32, radius: f32, width: f32) -> f32 {
    return length(vec2f(length(a)-radius,h))-width;
}

fn petal(a: vec2f, count: f32, turn: f32) -> vec2f {
    var k: f32 = TAU/count;
    var theta: f32 = atan2(a.y,a.x+0.00001)+turn;
    var phi: f32 = (fract(theta/k+0.5)-0.5)*k;
    return vec2f(cos(phi),sin(phi))*length(a);
}

fn tree(p: vec3f, radius: f32, fork: f32, pulse: f32) -> f32 {
    var shrink: f32 = radius;
    var a: vec3f = p/radius;
    var c: f32 = cos(fork);
    var s: f32 = sin(fork);
    var tw: f32 = 1.183+0.155*pulse;
    var spin: vec2f = vec2f(cos(tw),sin(tw));
    var distanceToTree: f32 = 35.0;
    for (var j: i32 =0; j<7; j++) {
        var h: f32 = clamp(a.y,0.0,1.0);
        var twig: f32 = length(a-vec3f(0.0,h,0.0))-0.176+0.099*h;
        distanceToTree = min(distanceToTree,twig*shrink);
        a.y -= 0.963;
        a.x = abs(a.x);
        a = vec3f(a.x*c-a.y*s,a.x*s+a.y*c,a.z);
        a = vec3f(a.x*spin.x-a.z*spin.y,a.y,a.x*spin.y+a.z*spin.x)*1.524;
        shrink *= 0.65617;
    }
    return distanceToTree*0.921;
}

fn land(w: vec3f, b: vec2f) -> vec3f {
    var x: f32 = w.x;
    var y: f32 = w.y;
    var z: f32 = w.z;
    var s: f32 = spread-0.5;
    var baseD: f32 = 38.0;
    var q: vec3f = w;

    var c: vec2f = vec2f(x,z-0.866);
    var garden: vec2f = petal(c,7.0,0.167);
    var branch: f32 = tree(vec3f(garden.x-3.111-0.791*s,y+0.24,garden.y),0.683+0.717*smoothstep(-2.841,-1.071,c.y),0.841,b.y);
    var bedD: f32 = max(y+0.15,1.287-length(c));
    var mass: f32 = min(branch,bedD);
    baseD = ring(c,y+0.17,1.54,0.28);

    var d: f32 = mass;
    var sc: f32 = 0.74800;
    var trap: f32 = 0.99;
    if (mass < sc*0.762) {
        var u: vec3f = q/sc;

        u.y *= 0.368;
        for (var j: i32 =0; j<4; j++) {
            var a: vec3f = abs(fract(0.5*u+vec3f(0.5))*2.0-vec3f(1.0));
            var stem: f32 = length(vec2f(a.x-0.391*a.y,a.z-0.211*a.y));
            var bone: f32 = max(0.0,0.717-stem);
            d -= bone*sc*(0.113+0.209*form);
            trap = min(trap,abs(stem-0.144));
            u = vec3f(u.x*0.89-u.z*0.455,u.y+0.138*u.x,u.x*0.455+u.z*0.89)*2.57+vec3f(0.917,0.331,0.59);
            sc *= 0.3891;
        }
    }
    var stoneId: f32 = 0.0;
    if (baseD < d) {
        stoneId = 1.0;
        trap = 0.463;
        d = baseD;
    }
    var seaD: f32 = y- -0.46200;
    if (seaD < d) {
        stoneId = 2.0;
        d = seaD;
    }
    return vec3f(d,trap,stoneId);
}

fn fpGradient(w: vec3f, b: vec2f, e: f32) -> vec3f {
    var k: vec2f = vec2f(1.0,-1.0);
    var g: vec3f = k.xyy*land(w+k.xyy*e,b).x+k.yyx*land(w+k.yyx*e,b).x;
    g += k.yxy*land(w+k.yxy*e,b).x+k.xxx*land(w+k.xxx*e,b).x;
    return normalize(g+vec3f(0.00000001,0.0,0.0));
}

fn weather(delta: vec3f, b: vec2f) -> f32 {
    var u: vec3f = delta/1.42700;

    var drift: vec2f = u.xz-vec2f(0.258*sin(1.12*u.y+b.x)+0.26*u.y,0.241*b.y);
    var aperture: f32 = (0.854+0.312*sin(5.34*drift.x+u.y+b.y*2.71))/(1.0+3.23*dot(drift,drift)+0.184*u.y*u.y);
    return aperture;
}

fn firmament(ray: vec3f, sun: vec3f, b: vec2f) -> vec3f {
    var cloud: vec3f = ray*vec3f(5.36,14.7,7.2)+vec3f(b.x*1.19,b.y*0.442,b.y*1.421);
    var cloudMass: f32 = 0.0;
    var weight: f32 = 0.42;
    for (var ck: i32 =0; ck<4; ck++) {
        cloudMass += weight*dot(sin(cloud),cos(cloud.zxy));
        cloud = cloud.yzx*2.17+vec3f(1.138,3.17,0.875);
        weight *= 0.49;
    }
    var h: f32 = clamp(ray.y*0.871+0.065,0.0,1.0);
    var gap: f32 = smoothstep(-0.266,0.751,cloudMass);
    var glance: f32 = clamp(dot(ray,sun),0.0,1.0);
    var dome: vec3f = vec3f(0.28398, 0.20763, 0.27181)*(0.816+0.217*cloudMass)*(1.24-0.839*h);
    var horizon: vec3f = vec3f(1.00000, 0.56774, 0.13969)*(0.064+0.522*glance*glance+0.853*pow(glance,8.0))*(0.369+0.862*gap);
    return (dome+horizon)*(0.41+lighting)*0.45300;
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var b: vec2f = vec2f(cos(t),sin(t))*motion;
    var pulse: vec2f = vec2f(2.0*b.x*b.y,b.x*b.x-b.y*b.y);
    var deltaEye: vec3f = vec3f(0.69400, -0.38100, 0.62700)*b.y+vec3f(0.40322, -0.00614, -0.42334)*b.x;
    deltaEye.y += 0.08400*pulse.x;
    var eye: vec3f = vec3f(2.39000, 3.97000, -4.42000) + deltaEye;
    var aim: vec3f = vec3f(0.46700, 0.35200, 0.76300)+deltaEye*0.40113+vec3f(0.211*b.x,0.117*pulse.y,-0.136*b.y);
    var forward: vec3f = normalize(aim-eye);
    var upSeed: vec3f = vec3f(0.00000+0.03800*b.x,1.0,0.013*b.y);
    var sideways: vec3f = normalize(cross(upSeed,forward));
    var upright: vec3f = cross(forward,sideways);
    var ray: vec3f = normalize(forward*1.14900+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        var rigAxial: vec3f = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    var sun: vec3f = normalize(vec3f(-0.83900, 0.45200, 0.10200)+vec3f(0.29380, 0.11000, 0.31882)*b.y*0.303+vec3f(0.0,0.14*b.x,0.0));
    var lamp: vec3f = vec3f(0.01700, 1.44900, 0.83100)+vec3f(0.524*b.x,0.371*b.y+0.182*pulse.x,0.208*b.x)*0.69780;
    var dist: f32 = 0.018;
    var eps: f32 = 0.001;
    var farD: f32 = 43.00000;
    var px: f32 = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    var path: f32 = 0.0;
    var litFog: f32 = 0.0;
    var cloudDepth: f32 = 0.0;
    var lightGain: f32 = (0.29+1.571*lighting)*1.00000;
    var w: vec3f = eye;
    var h: vec3f = vec3f(0.0);
    var found: bool = false;
    var bounce: bool = false;
    var reflected: f32 = 1.0;
    var lastStep: f32 = 0.0;
    var glints: f32 = 0.0;
    for (var j: i32 =0; j<112; j++) {
        w = eye+ray*dist;
        h = land(w,b);
        eps = max(0.00118,px*(dist+path));
        if (h.x < eps) {
            if (h.z > 1.5 && !bounce) {
                var surf: vec2f = w.xz*vec2f(3.81,12.19)+vec2f(3.11*b.x,5.16*b.y);
                var swell: f32 = sin(surf.y+1.89*cos(surf.x*0.416)+2.26*b.x);
                var ripple: f32 = sin(4.38*surf.y+0.66*surf.x+1.29*sin(0.75*surf.x)+2.85*b.y);
                var wave: vec3f = normalize(vec3f(0.014*cos(surf.x+0.28*surf.y),1.0,0.021*swell+0.011*ripple));
                reflected = 0.31+0.59*pow(1.0-abs(dot(ray,wave)),3.0);
                ray = reflect(ray,wave);
                ray.y = max(0.04,ray.y);
                ray = normalize(ray);
                path = dist;
                dist = 0.047;
                eye = w+vec3f(0.0,0.019,0.0);
                bounce = true;
                continue;
            }
            found = true;
            break;
        }
        var stepD: f32 = min(1.31,h.x*0.66300);
        var mist: f32 = weather(w+ray*(0.49*stepD)-lamp,b);
        var extinction: f32 = 1.0/(1.0+0.108*(dist+path));
        litFog += mist*extinction*stepD*reflected;
        var vapour: f32 = 0.91+0.234*sin(0.812*w.y-0.218*w.x+b.x*1.73)+0.117*cos(0.732*w.z+1.41*w.y+b.y*1.46);
        cloudDepth += stepD*vapour;

        lastStep = h.x;
        dist += stepD;
        if (dist+path > farD) { break; }
    }
    var atmosphereK: vec3f = firmament(ray,sun,b);
    var col: vec3f = atmosphereK;
    var travel: f32 = dist+path;
    var focusZ: f32 = 0.973;
    var fogAmount: f32 = 1.0-exp(-0.07200*max(0.0,cloudDepth-0.71));
    var directionK: f32 = clamp(dot(sun,ray),0.0,1.0);
    var distant: vec3f = vec3f(0.28398, 0.20763, 0.27181)*0.45300*(0.524+0.239*ray.y)+vec3f(1.00000, 0.56774, 0.13969)*1.44000*(0.032+0.265*pow(directionK,5.0));
    if (found || (lastStep < 3.1*eps && travel < farD)) {
        var n: vec3f = fpGradient(w,b,eps*0.761);
        if(dot(n,ray)>0.0) { n = -n; }
        var a: f32 = max(0.029,eps*4.0);
        var oc1: f32 = clamp(land(w+n*a,b).x/a,0.0,1.0);
        var oc2: f32 = clamp(land(w+n*(0.173+0.773*a),b).x/(0.173+0.773*a),0.0,1.0);
        var oc3: f32 = clamp(land(w+n*0.671,b).x/0.671,0.0,1.0);
        var cavity: f32 = 0.072+0.226*oc1+0.339*oc2+0.363*oc3;
        var direct: f32 = max(dot(n,sun),0.0);
        var shadow: f32 = 1.0;
        if (direct > 0.01) {
            var reach: f32 = max(0.041,eps*4.6);
            for (var k: i32 =0; k<10; k++) {
                var obstruction: f32 = land(w+n*(eps*2.26)+sun*reach,b).x;
                shadow = min(shadow,clamp(4.31*obstruction/reach,0.0,1.0));
                if (shadow<0.017 || reach>5.7) { break; }
                reach += clamp(obstruction,0.041,1.096);
            }
        }
        var etch: vec3f = w*vec3f(4.27,9.36,6.43);
        var coarse: f32 = dot(sin(etch),cos(etch.yzx*0.613));
        var fineK: f32 = dot(sin(4.13*etch.zxy+vec3f(coarse)),cos(etch*3.21));
        var tint: f32 = clamp(0.31+0.139*coarse+0.089*fineK*detail+0.23*oc3+0.27*h.y,0.0,1.0);
        var densityK: f32 = mix(0.421,tint,0.72000);
        var albedo: vec3f = mix(vec3f(0.05319, 0.01751, 0.00893),vec3f(0.53969, 0.26384, 0.07334),densityK);
        var facing: f32 = clamp(dot(n,-ray),0.0,1.0);
        var fresnel: f32 = pow(1.0-facing,3.17);
        var bulbRay: vec3f = normalize(lamp-w+vec3f(0.00001));
        var side: f32 = max(0.0,dot(bulbRay,n));
        var attenuation: f32 = weather(w-lamp,b);
        var exponent: f32 = 33.00000*(0.512+tint);
        var beam: f32 = pow(max(0.0,dot(n,normalize(sun-ray+vec3f(0.000001)))),exponent);
        var polish: f32 = pow(max(0.0,dot(n,normalize(bulbRay-ray+vec3f(0.000001)))),exponent*0.619);
        var bounceK: vec3f = (vec3f(0.28398, 0.20763, 0.27181)*(0.421+0.221*n.y)+vec3f(1.00000, 0.56774, 0.13969)*(0.107-0.076*n.y))*(0.32+0.45300);
        var keyK: vec3f = vec3f(1.00000, 0.56774, 0.13969)*(0.31+2.971*lighting)*1.65000*shadow;
        var caustic: vec3f = vec3f(1.00000, 0.89174, 0.47510)*attenuation*lightGain;
        col = albedo*(bounceK+direct*keyK)*cavity;
        col += caustic*(albedo*(0.547+3.633*side)+vec3f(0.021+0.126*side))*cavity;
        col += 0.52000*(keyK*beam+caustic*polish*1.269+fresnel*cavity*(vec3f(0.28398, 0.20763, 0.27181)*0.338+caustic*0.825));
        var flash: f32 = 0.53+0.46*cos(2.13*w.y+0.791*w.x-1.26*w.z+1.17*coarse+3.11*b.x+1.648*b.y);
        var crack: f32 = 1.0-smoothstep(0.003,0.024+0.024*detail,h.y);
        col += vec3f(1.00000, 0.89174, 0.47510)*(0.11000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+6.18600),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);
    if (bounce) {
        col *= vec3f(0.39,0.438,0.467)+vec3f(0.48*reflected);
        col += vec3f(0.28398, 0.20763, 0.27181)*0.053;
    }
    col += vec3f(1.00000, 0.89174, 0.47510)*litFog*(0.087*lightGain*1.44000/1.19457);

    var radiance: vec3f = max(vec3f(0.0),col*1.338);
    var film: vec3f = radiance*(vec3f(0.091)+radiance*2.35)/(radiance*(radiance*2.071+vec3f(0.614))+vec3f(0.13));
    if (nmExtendedColor) { return vec4f(sqrt(max(film, vec3f(0.0))) + nmHighlight(radiance), focusZ); }
    return vec4f(sqrt(clamp(film,vec3f(0.0),vec3f(1.0))),focusZ);
}

fn renderAt(coord: vec2f) -> vec4f {
    let uv = (coord - 0.5 * fullResolution) / (fullResolution.y * zoom);
    let theta = rotation * PI / 180.0;
    let p = cos(theta) * uv + sin(theta) * vec2f(-uv.y, uv.x);
    let t = TAU * fract(select(time + phase, phase, motion == 0.0));
    return scene(p, t);
}

@fragment
fn main(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return renderAt(position.xy);
}
