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

// Apply the program view relative to the opening shot.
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

fn rep(x: f32, period: f32) -> f32 {
    return period*(fract(x/period+0.5)-0.5);
}

fn ridge(a: vec2f) -> f32 {
    var u: vec2f = a*0.374;
    var wave: f32 = sin(u.x)*cos(u.y);
    u = vec2f(1.63*u.x+1.14*u.y,1.63*u.y-1.14*u.x);
    wave += 0.46*sin(u.x+1.8)*cos(u.y);
    u = vec2f(1.84*u.x+1.28*u.y,1.84*u.y-1.28*u.x);
    return wave+0.171*sin(u.x-1.1)*cos(u.y);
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

fn land(w: vec3f, t: f32) -> vec3f {
    var x: f32 = w.x;
    var y: f32 = w.y;
    var z: f32 = w.z;
    var s: f32 = spread-0.5;
    var baseD: f32 = 38.0;
    var q: vec3f = w;

    var openD: f32 = length(vec2f(x+0.26,z+0.421))-1.526-0.729*s;
    var arrival: f32 = t-(1.327*y-0.689*x+0.743*z);
    var carrier: f32 = sin(arrival);
    var bloom: f32 = motion*carrier;
    var mass: f32 = max(abs(y-1.73)-0.348,-openD-0.256*bloom);
    mass = min(mass,y+1.466-0.321*ridge(w.xz));
    baseD = tree(vec3f(rep(x,2.386),y+1.577,rep(z,2.661)),1.141+0.221*bloom,0.856,bloom);
    q = vec3f(x+0.49,y-1.514,z);

    var d: f32 = mass;
    var sc: f32 = 2.67400;
    var trap: f32 = 0.99;
    if (mass < sc*0.762) {
        var u: vec3f = q/sc;
        // Advance the delayed response through the folds without another sine per level.
        var leading: f32 = motion*carrier;
        var echo: f32 = motion*sin(arrival-0.66);

        for(var j: i32 =0; j<4; j++) {
            u = fract(u*0.5+vec3f(0.5))*2.0-vec3f(1.0);
            var r2: f32 = max(dot(u,u),0.045);
            var sphere: f32 = sqrt(r2);
            d = max(d,min((0.403+0.391*form+0.118*echo-sphere)*sc,mass+1.06*sc));
            trap = min(trap,abs(sphere-0.791));
            var magnification: f32 = 1.855/r2;
            u *= magnification;
            sc /= magnification;
            var following: f32 = 1.579984*echo-leading;
            leading = echo;
            echo = following;
        }
    }
    var stoneId: f32 = 0.0;
    if (baseD < d) {
        stoneId = 1.0;
        trap = 0.463;
        d = baseD;
    }

    return vec3f(d,trap,stoneId);
}

fn fpGradient(w: vec3f, t: f32, e: f32) -> vec3f {
    var k: vec2f = vec2f(1.0,-1.0);
    var g: vec3f = k.xyy*land(w+k.xyy*e,t).x+k.yyx*land(w+k.yyx*e,t).x;
    g += k.yxy*land(w+k.yxy*e,t).x+k.xxx*land(w+k.xxx*e,t).x;
    return normalize(g+vec3f(0.00000001,0.0,0.0));
}

fn weather(delta: vec3f, b: vec2f) -> f32 {
    var u: vec3f = delta/2.61200;

    var crest: f32 = u.x+u.y*0.418+u.z*0.279;
    var aperture: f32 = 1.16/(1.0+7.8*crest*crest+0.23*u.z*u.z+0.437*u.y*u.y);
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
    var dome: vec3f = vec3f(0.17697, 0.39984, 0.46472)*(0.816+0.217*cloudMass)*(1.24-0.839*h);
    var horizon: vec3f = vec3f(1.00000, 0.69284, 0.44934)*(0.064+0.522*glance*glance+0.853*pow(glance,8.0))*(0.369+0.862*gap);
    return (dome+horizon)*(0.41+lighting)*0.17700;
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var deltaEye: vec3f = vec3f(0.43924, 0.22618, 0.38186)*motion;
    var eye: vec3f = vec3f(0.66700, 3.92600, -2.75100) + deltaEye
        + vec3f(-0.082,-0.33,0.32) * (motion * (1.0-cos(t+0.53*sin(t))));
    var aim: vec3f = vec3f(-0.53100, -0.47600, 0.99300)+deltaEye*0.08935+vec3f(0.211*motion,0.117*motion*motion,0.0);
    var forward: vec3f = normalize(aim-eye);
    var upSeed: vec3f = vec3f(0.00000+0.03800*motion,1.0,0.0);
    var sideways: vec3f = normalize(cross(upSeed,forward));
    var upright: vec3f = cross(forward,sideways);
    var ray: vec3f = normalize(forward*0.82100+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        var rigAxial: vec3f = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    var b: vec2f = vec2f(cos(t),0.61*sin(2.0*t+0.49)+0.24*sin(3.0*t))*motion;
    var sun: vec3f = normalize(vec3f(-0.54100, 0.74200, 0.29100)+vec3f(0.48230, 0.11000, 0.20558)*b.y*0.303+vec3f(0.0,0.091,0.0));
    var lamp: vec3f = vec3f(-0.64000, -0.03300, 0.94100)+vec3f(0.524*b.x,0.181*b.x,0.208*b.x)*1.27727;
    var dist: f32 = 0.018;
    var eps: f32 = 0.001;
    var farD: f32 = 24.26357;
    var px: f32 = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    var path: f32 = 0.0;
    var litFog: f32 = 0.0;
    var cloudDepth: f32 = 0.0;
    var lightGain: f32 = (0.29+1.571*lighting)*(1.0+0.43*b.y)*0.67300;
    var w: vec3f = eye;
    var h: vec3f = vec3f(0.0);
    var found: bool = false;
    var bounce: bool = false;
    var reflected: f32 = 1.0;
    var lastStep: f32 = 0.0;
    var glints: f32 = 0.0;
    for (var j: i32 =0; j<112; j++) {
        w = eye+ray*dist;
        h = land(w,t);
        eps = max(0.00118,px*(dist+path));
        if (h.x < eps) {

            found = true;
            break;
        }
        var stepD: f32 = min(1.31,h.x*0.66300);
        var mist: f32 = weather(w+ray*(0.49*stepD)-lamp,b);
        var extinction: f32 = 1.0/(1.0+0.108*(dist+path));
        litFog += mist*extinction*stepD*reflected;
        var vapour: f32 = 0.91+0.234*sin(0.812*w.y-0.218*w.x+b.x*1.73)+0.117*cos(0.732*w.z+1.41*w.y+b.y*1.46);
        cloudDepth += stepD*vapour;
        var mote: vec3f = w*vec3f(1.23,1.419,1.32);
        mote.x += 0.261*b.x+0.146*sin(mote.z);
        mote.y += 1.0*t/TAU;
        var cell: vec3f = floor(mote);
        var dr: f32 = fract(dot(cell,vec3f(0.4539,0.0,0.21187)));
        var fleck: vec3f = fract(mote)-vec3f(0.183+0.514*dr,0.492,0.871-0.632*dr);
        var nearMote: f32 = max(0.0,1.0-dot(fleck,fleck)*175.0);
        glints += nearMote*min(1.0,stepD*18.9)*extinction;
        lastStep = h.x;
        dist += stepD;
        if (dist+path > farD) { break; }
    }
    var atmosphereK: vec3f = firmament(ray,sun,b);
    var col: vec3f = atmosphereK;
    var travel: f32 = dist+path;
    var focusZ: f32 = 0.973;
    var fogAmount: f32 = 1.0-exp(-0.12900*max(0.0,cloudDepth-0.71));
    var directionK: f32 = clamp(dot(sun,ray),0.0,1.0);
    var distant: vec3f = vec3f(0.17697, 0.39984, 0.46472)*0.17700*(0.524+0.239*ray.y)+vec3f(1.00000, 0.69284, 0.44934)*1.02000*(0.032+0.265*pow(directionK,5.0));
    if (found || (lastStep < 3.1*eps && travel < farD)) {
        var n: vec3f = fpGradient(w,t,eps*0.761);
        if(dot(n,ray)>0.0) { n = -n; }
        var a: f32 = max(0.029,eps*4.0);
        var oc1: f32 = clamp(land(w+n*a,t).x/a,0.0,1.0);
        var oc2: f32 = clamp(land(w+n*(0.173+0.773*a),t).x/(0.173+0.773*a),0.0,1.0);
        var oc3: f32 = clamp(land(w+n*0.671,t).x/0.671,0.0,1.0);
        var cavity: f32 = 0.072+0.226*oc1+0.339*oc2+0.363*oc3;
        var direct: f32 = max(dot(n,sun),0.0);
        var shadow: f32 = 1.0;
        if (direct > 0.01) {
            var reach: f32 = max(0.041,eps*4.6);
            for (var k: i32 =0; k<10; k++) {
                var obstruction: f32 = land(w+n*(eps*2.26)+sun*reach,t).x;
                shadow = min(shadow,clamp(4.31*obstruction/reach,0.0,1.0));
                if (shadow<0.017 || reach>5.7) { break; }
                reach += clamp(obstruction,0.041,1.096);
            }
        }
        var etch: vec3f = w*vec3f(4.27,9.36,6.43);
        var coarse: f32 = dot(sin(etch),cos(etch.yzx*0.613));
        var fineK: f32 = dot(sin(4.13*etch.zxy+vec3f(coarse)),cos(etch*3.21));
        var tint: f32 = clamp(0.31+0.139*coarse+0.089*fineK*detail+0.23*oc3+0.27*h.y,0.0,1.0);
        var densityK: f32 = mix(0.421,tint,0.47000);
        var albedo: vec3f = mix(vec3f(0.00667, 0.03459, 0.04599),vec3f(0.31764, 0.55083, 0.42425),densityK);
        var facing: f32 = clamp(dot(n,-ray),0.0,1.0);
        var fresnel: f32 = pow(1.0-facing,3.17);
        var bulbRay: vec3f = normalize(lamp-w+vec3f(0.00001));
        var side: f32 = max(0.0,dot(bulbRay,n));
        var attenuation: f32 = weather(w-lamp,b);
        var exponent: f32 = 50.00000*(0.512+tint);
        var beam: f32 = pow(max(0.0,dot(n,normalize(sun-ray+vec3f(0.000001)))),exponent);
        var polish: f32 = pow(max(0.0,dot(n,normalize(bulbRay-ray+vec3f(0.000001)))),exponent*0.619);
        var bounceK: vec3f = (vec3f(0.17697, 0.39984, 0.46472)*(0.421+0.221*n.y)+vec3f(1.00000, 0.69284, 0.44934)*(0.107-0.076*n.y))*(0.32+0.17700);
        var keyK: vec3f = vec3f(1.00000, 0.69284, 0.44934)*(0.31+2.971*lighting)*0.65000*shadow;
        var caustic: vec3f = vec3f(0.08454, 0.97056, 0.67425)*attenuation*lightGain;
        col = albedo*(bounceK+direct*keyK)*cavity;
        col += caustic*(albedo*(0.547+3.633*side)+vec3f(0.021+0.126*side))*cavity;
        col += 0.32000*(keyK*beam+caustic*polish*1.269+fresnel*cavity*(vec3f(0.17697, 0.39984, 0.46472)*0.338+caustic*0.825));
        var flash: f32 = 0.53+0.46*cos(2.13*w.y+0.791*w.x-1.26*w.z+1.17*coarse+3.11*b.x+1.648*b.y);
        var crack: f32 = 1.0-smoothstep(0.003,0.024+0.024*detail,h.y);
        col += vec3f(0.08454, 0.97056, 0.67425)*(0.64000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+4.90000),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);

    col += vec3f(0.08454, 0.97056, 0.67425)*litFog*(0.087*lightGain*1.02000/1.61617);
    col += glints*(0.179+0.51*lighting)*(vec3f(1.00000, 0.69284, 0.44934)*0.51+vec3f(0.17697, 0.39984, 0.46472)*0.49)*0.61600;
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
