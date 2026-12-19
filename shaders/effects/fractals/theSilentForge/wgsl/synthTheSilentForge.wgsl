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

fn rect(p: vec2f, extent: vec2f) -> f32 {
    var d: vec2f = abs(p)-extent;
    return min(0.0,max(d.x,d.y))+length(max(d,vec2f(0.0)));
}

fn petal(a: vec2f, count: f32, turn: f32) -> vec2f {
    var k: f32 = TAU/count;
    var theta: f32 = atan2(a.y,a.x+0.00001)+turn;
    var phi: f32 = (fract(theta/k+0.5)-0.5)*k;
    return vec2f(cos(phi),sin(phi))*length(a);
}

fn land(w: vec3f, t: f32) -> vec3f {
    var x: f32 = w.x;
    var y: f32 = w.y;
    var z: f32 = w.z;
    var s: f32 = spread-0.5;
    var baseD: f32 = 38.0;
    var q: vec3f = w;

    var facet: vec2f = petal(w.xz,10.0,0.153);
    var arrival: f32 = t-(0.96*x-0.692*z);
    var carrier: f32 = sin(arrival);
    var vent: f32 = motion*(1.45*smoothstep(-0.15,0.94,carrier)-0.45);
    var shellD: f32 = 4.17+1.378*s-facet.x+0.121*y-0.257*vent;
    var outlet: f32 = rect(vec2f(facet.y,y-0.773),vec2f(0.539+0.27*vent,0.967+0.504*vent));
    var mass: f32 = max(shellD,-outlet);
    mass = min(mass,rect(vec2f(facet.x-3.288,facet.y-0.986),vec2f(0.438,0.242)));
    q = vec3f(facet.x,y-0.35,facet.y);

    var d: f32 = mass;
    var sc: f32 = 2.34300;
    var trap: f32 = 0.99;
    if (mass < sc*0.762) {
        var u: vec3f = q/sc;
        // Advance the delayed response through the folds without another sine per level.
        var leading: f32 = motion*carrier;
        var echo: f32 = motion*sin(arrival-0.84);

        var seedP: vec3f = u;
        var dr: f32 = 1.0;
        for(var j: i32 =0; j<5; j++) {
            u = clamp(u,vec3f(-1.0),vec3f(1.0))*2.0-u;
            var r: f32 = dot(u,u);
            var k: f32 = (1.654+0.56*form)/clamp(r,0.29,1.0);
            trap = min(trap,abs(abs(u.y)-0.728));
            var bore: f32 = (0.577+0.13*echo-max(abs(u.x),abs(u.z)))*sc/dr;
            d = max(d,min(bore,mass+sc*0.587/dr));
            u = u*k+seedP;
            dr = dr*k+1.0;
            var following: f32 = 1.334926*echo-leading;
            leading = echo;
            echo = following;
        }
        d += 0.061*sc*min(1.0,length(u)/dr);
    }
    var stoneId: f32 = 0.0;
    if (baseD < d) {
        stoneId = 1.0;
        trap = 0.463;
        d = baseD;
    }
    var seaD: f32 = y- -0.72000;
    if (seaD < d) {
        stoneId = 2.0;
        d = seaD;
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
    var u: vec3f = delta/2.61300;

    var diamond: f32 = abs(u.x)+abs(u.y)+0.411*abs(u.z);
    var aperture: f32 = 1.427/(1.0+1.73*diamond*diamond);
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
    var dome: vec3f = vec3f(0.19372, 0.23682, 0.39984)*(0.816+0.217*cloudMass)*(1.24-0.839*h);
    var horizon: vec3f = vec3f(1.00000, 0.43922, 0.18026)*(0.064+0.522*glance*glance+0.853*pow(glance,8.0))*(0.369+0.862*gap);
    return (dome+horizon)*(0.41+lighting)*0.17700;
}

fn scene(p: vec2f, t: f32) -> vec4f {
    var deltaEye: vec3f = vec3f(0.45375, -0.00931, -0.43432)*motion;
    var eye: vec3f = vec3f(-1.31700, 0.65900, -2.35800) + deltaEye;
    var aim: vec3f = vec3f(0.57100, 1.23900, 2.64300)+deltaEye*0.39335+vec3f(0.211*motion,0.117*motion*motion,0.0);
    var forward: vec3f = normalize(aim-eye);
    var upSeed: vec3f = vec3f(0.00000+0.03800*motion,1.0,0.0);
    var sideways: vec3f = normalize(cross(upSeed,forward));
    var upright: vec3f = cross(forward,sideways);
    var ray: vec3f = normalize(forward*0.82400+p.x*sideways+p.y*upright);
    if (rigChanged()) {
        eye = rigOrigin(eye, sideways, upright, forward, length(aim - eye));
        var rigAxial: vec3f = forward * dot(ray, forward);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), sideways, upright, forward);
    }
    var b: vec2f = vec2f(cos(t),0.51*cos(2.0*t)-0.32*sin(3.0*t-0.4))*motion;
    var sun: vec3f = normalize(vec3f(0.61800, 0.65200, -0.38000)+vec3f(0.42380, 0.11000, -0.23484)*b.y*0.303+vec3f(0.0,0.091,0.0));
    var lamp: vec3f = vec3f(0.76400, -0.28300, 3.25000)+vec3f(0.524*b.x,0.181*b.x,0.208*b.x)*1.27776;
    var dist: f32 = 0.018;
    var eps: f32 = 0.001;
    var farD: f32 = 24.26357;
    var px: f32 = min(0.00224,max(0.00029,0.445/fullResolution.y))*(1.29-detail*0.54);
    var path: f32 = 0.0;
    var litFog: f32 = 0.0;
    var cloudDepth: f32 = 0.0;
    var lightGain: f32 = (0.29+1.571*lighting)*(1.0+0.43*b.y)*1.81000;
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
    var fogAmount: f32 = 1.0-exp(-0.12900*max(0.0,cloudDepth-0.71));
    var directionK: f32 = clamp(dot(sun,ray),0.0,1.0);
    var distant: vec3f = vec3f(0.19372, 0.23682, 0.39984)*0.17700*(0.524+0.239*ray.y)+vec3f(1.00000, 0.43922, 0.18026)*1.02000*(0.032+0.265*pow(directionK,5.0));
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
        var densityK: f32 = mix(0.421,tint,0.83000);
        var albedo: vec3f = mix(vec3f(0.00667, 0.00599, 0.01241),vec3f(0.19031, 0.16093, 0.16093),densityK);
        var facing: f32 = clamp(dot(n,-ray),0.0,1.0);
        var fresnel: f32 = pow(1.0-facing,3.17);
        var bulbRay: vec3f = normalize(lamp-w+vec3f(0.00001));
        var side: f32 = max(0.0,dot(bulbRay,n));
        var attenuation: f32 = weather(w-lamp,b);
        var exponent: f32 = 32.00000*(0.512+tint);
        var beam: f32 = pow(max(0.0,dot(n,normalize(sun-ray+vec3f(0.000001)))),exponent);
        var polish: f32 = pow(max(0.0,dot(n,normalize(bulbRay-ray+vec3f(0.000001)))),exponent*0.619);
        var bounceK: vec3f = (vec3f(0.19372, 0.23682, 0.39984)*(0.421+0.221*n.y)+vec3f(1.00000, 0.43922, 0.18026)*(0.107-0.076*n.y))*(0.32+0.17700);
        var keyK: vec3f = vec3f(1.00000, 0.43922, 0.18026)*(0.31+2.971*lighting)*0.65000*shadow;
        var caustic: vec3f = vec3f(1.00000, 0.12819, 0.04092)*attenuation*lightGain;
        col = albedo*(bounceK+direct*keyK)*cavity;
        col += caustic*(albedo*(0.547+3.633*side)+vec3f(0.021+0.126*side))*cavity;
        col += 0.21000*(keyK*beam+caustic*polish*1.269+fresnel*cavity*(vec3f(0.19372, 0.23682, 0.39984)*0.338+caustic*0.825));
        var flash: f32 = 0.53+0.46*cos(2.13*w.y+0.791*w.x-1.26*w.z+1.17*coarse+3.11*b.x+1.648*b.y);
        var crack: f32 = 1.0-smoothstep(0.003,0.024+0.024*detail,h.y);
        col += vec3f(1.00000, 0.12819, 0.04092)*(1.41000*crack*flash*lightGain)*(0.256+1.221*attenuation);
        focusZ = clamp(0.061+0.871*travel/(travel+4.90000),0.04,0.961);
    } else {
        fogAmount *= 0.312;
    }
    col = mix(col,distant,fogAmount);
    if (bounce) {
        col *= vec3f(0.39,0.438,0.467)+vec3f(0.48*reflected);
        col += vec3f(0.19372, 0.23682, 0.39984)*0.053;
    }
    col += vec3f(1.00000, 0.12819, 0.04092)*litFog*(0.087*lightGain*1.02000/1.61648);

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
