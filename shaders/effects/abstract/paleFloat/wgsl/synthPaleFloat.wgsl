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

const PI: f32 = 3.14159265359;
const TAU: f32 = 6.28318530718;

fn abRotate(u: vec2f, a: f32) -> vec2f {
    return cos(a)*u+sin(a)*vec2f(-u.y,u.x);
}
// Preserve the original lattice phases with Q24 fixed-point products.
// Split the operands so both backends need only unsigned 32-bit arithmetic.
fn phaseProduct(a: u32, b: u32) -> u32 {
    let ah: u32 = a >> 16u;
    let bh: u32 = b >> 16u;
    let al: u32 = a & 65535u;
    let bl: u32 = b & 65535u;
    // Overflow in the final mix discards only whole cycles.
    return ((ah * bh) << 8u) + ((ah * bl + al * bh + ((al * bl) >> 16u) + 128u) >> 8u);
}

fn phaseMix(p: vec3u) -> f32 {
    let q: vec3u = p.yzx + vec3u(657163520u);
    let d: u32 = phaseProduct(p.x, q.x) + phaseProduct(p.y, q.y) + phaseProduct(p.z, q.z);
    return f32(phaseProduct(p.x + p.y + d + d, p.z + d) & 16777215u) / 16777216.0;
}

fn latticePhase(cell: vec2i) -> vec3u {
    let key: vec3u = vec3u(13837848u, 13824426u, 13059385u);
    var r: vec3u = bitcast<vec3u>(cell.xyx) * key;
    // Retain the original phase spacing farther from the image center.
    var mask: vec3u = (vec3u(abs(cell.xyx)) * (key >> vec3u(8u))) >> vec3u(16u);
    mask |= mask >> vec3u(1u);
    mask |= mask >> vec3u(2u);
    mask |= mask >> vec3u(4u);
    mask |= mask >> vec3u(8u);
    let odd: vec3u = min(min(mask, r & (mask + vec3u(1u))), vec3u(1u));
    r = (r + (mask >> vec3u(1u)) + odd) & ~mask;
    return ((r + vec3u(3u) + ((r >> vec3u(3u)) & vec3u(1u))) >> vec3u(3u)) & vec3u(16777215u);
}

fn abHash(cell: vec2i) -> f32 {
    return phaseMix(latticePhase(cell));
}
fn abNoise(p: vec2f) -> f32 {
    var i: vec2f = floor(p);
    var f: vec2f = fract(p);
    var u: vec2f = f*f*f*(f*(f*6.0-vec2f(15.0))+vec2f(10.0));
    let loPhase = latticePhase(vec2i(i));
    let hiPhase = latticePhase(vec2i(i) + vec2i(1));
    var a: f32 = mix(phaseMix(loPhase),phaseMix(vec3u(hiPhase.x, loPhase.y, hiPhase.z)),u.x);
    var b: f32 = mix(phaseMix(vec3u(loPhase.x, hiPhase.y, loPhase.z)),phaseMix(hiPhase),u.x);
    return mix(a,b,u.y);
}
fn abCloud(p: vec2f) -> f32 {
    var u: vec2f = abRotate(p*2.12,0.72)+vec2f(3.7,8.1);
    var v: vec2f = abRotate(u*2.07,-0.43)+vec2f(8.6,4.3);
    return abNoise(p)*0.537+abNoise(u)*0.267+abNoise(v)*0.131+abNoise(v*2.11)*0.065;
}
fn abCurl(p: vec2f, a: f32) -> vec2f {
    var flow: vec2f = vec2f(0.35*sin(2.0*a+1.6*p.y),0.63*sin(a-1.1*p.x)+0.21*sin(2.0*a-1.4*p.x));
    var x: f32 = abCloud(p+flow*0.54+vec2f(11.4,3.7));
    var y: f32 = abCloud(abRotate(p,1.81)-flow*0.46);
    return vec2f(y-0.5,0.5-x);
}
fn abFog(p: vec2f, a: f32) -> f32 {
    var f: vec2f = p;
    var strength: f32 = 0.5;
    var total: f32 = 0.0;
    for(var j: i32 =0;j<5;j++){
        var k: f32 = f32(j);
        f += 0.66*vec2f(cos(f.y+a+k),sin(f.x-2.0*a+k+0.36*sin(a-k)));
        total += strength*abNoise(f+vec2f(4.51,1.59));
        strength *= 0.51;
        f = abRotate(f*2.07,0.82);
    }
    return total;
}
fn abVelvet(h: f32, widthV: f32) -> f32 {
    var v: f32 = h/max(0.00001,widthV);
    return exp(-v*v);
}
fn abPulse(p: vec2f) -> f32 {
    return exp(-dot(p,p));
}
fn abShade(d: f32, a: vec3f, b: vec3f, c: vec3f) -> vec3f {
    var mid: vec3f = mix(a,b,smoothstep(0.04,0.62,d));
    return mix(mid,c,smoothstep(0.58,1.0,d));
}
fn abOver(under: vec4f, tint: vec3f, alpha: f32, z: f32) -> vec4f {
    var w: f32 = clamp(alpha,0.0,1.0);
    return mix(under,vec4f(tint,z),w);
}
fn abGlow(under: vec4f, tint: vec3f, amount: f32, z: f32) -> vec4f {
    var intensity: f32 = max(0.0,amount);
    return vec4f(under.rgb+tint*intensity,mix(under.w,z,1.0-exp(-intensity)));
}
fn abSwirl(p: vec2f, a: f32, power: f32) -> vec2f {
    var m: f32 = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
fn scene(p: vec2f, cyclePhase: f32) -> vec4f {
    var A: vec3f = vec3f(0.94928,0.94928,0.59397);
    var B: vec3f = vec3f(0.51595,0.66489,0.66489);
    var C: vec3f = vec3f(0.05873,0.32152,0.45825);
    var D: vec3f = vec3f(0.01716,0.07539,0.26363);
    var E: vec3f = vec3f(1.00000,0.82452,0.42812);
    let t = cyclePhase - (2.34*p.x-0.43*cos(3.1*p.y))*0.945;
    var l: vec2f = vec2f(0.35*sin(2.0*t+1.6*p.y),0.63*sin(t-1.1*p.x)+0.21*sin(2.0*t-1.4*p.x));
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(0.23000,-0.19000),0.29000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,1.21000*gain);
    {
        var mass: f32 = 0.0;
        var pressure: vec2f = vec2f(0.0);
        for(var j: i32 =0;j<8;j++){
            var k: f32 = f32(j);
            var coreV: vec2f = vec2f(0.43*cos(k*2.86)+0.17*sin(t-1.27*k),0.28*sin(k*1.62)+0.11*sin(2.0*t+k));
            var v: vec2f = (q-coreV)/(0.29000*soft);
            var amp: f32 = abPulse(v);
            mass += amp;
            pressure += amp*v;
        }
        var surfaceV: f32 = smoothstep(0.13,0.84,mass);
        var highlight: f32 = abVelvet(dot(pressure,vec2f(0.66,0.73))-0.34,0.14);
        var dye: vec3f = abShade(0.25+0.64*surfaceV+0.1*pressure.y,C,D,B);
        ink = abOver(ink,dye,surfaceV,0.37000);
        ink = abGlow(ink,E,highlight*surfaceV*0.53000*detail,0.37000);
    }
    {
        var smoke: f32 = abFog(q*1.47000+vec2f(0.14*cos(2.0*t+q.y),0.43*sin(1.9*q.x-t)),-t);
        var amountV: f32 = smoothstep(0.22,0.82,smoke)*0.33000*(1.0);
        ink = abOver(ink,E,amountV,0.55000);
    }
    q = abRotate(p-vec2f(-0.04000,0.12000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,2.61000*gain);
    {
        var u: vec2f = q*1.62000;
        var fog: f32 = 0.0;
        var drag: vec2f = abCurl(u,t);
        for(var j: i32 =0;j<6;j++){
            var k: f32 = f32(j);
            var offsetV: vec2f = gain*abRotate(drag,1.3+k*0.21);
            u += 0.81000*offsetV;
            fog += 0.1667*abCloud(u+l*0.23);
            drag = mix(drag,abCurl(u+vec2f(0.47),-t),0.41);
        }
        var spreadCol: vec3f = abShade(0.49+2.6*(fog-0.47),D,C,A);
        ink = abOver(ink,spreadCol,0.92000*smoothstep(0.71,0.94,0.87+drag.x),0.47);
    }
    var luminanceV: f32 = 0.56+0.77*lighting;
    var grain: f32 = (abHash(vec2i(floor(p*fullResolution.y)))-0.5)*0.006*detail;
    var col: vec3f = max(ink.rgb*luminanceV,vec3f(0.0));
    if (nmExtendedColor) { return vec4f(max(vec3f(0.0), pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53)) + nmHighlight(1.57 * col) + vec3f(grain)), clamp(ink.w,0.06,0.98)); }
    col = pow(vec3f(1.0)-exp(-1.57*col),vec3f(0.53));
    return vec4f(clamp(col+vec3f(grain),vec3f(0.0),vec3f(1.0)),clamp(ink.w,0.06,0.98));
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
