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
    var flow: vec2f = vec2f(0.41*sin(2.0*a+1.36*p.y),0.52*sin(a+0.82*p.x+1.64*p.y));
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
fn abDust(p: vec2f, a: f32, softness: f32) -> f32 {
    var cell: vec2f = floor(p);
    var u: vec2f = fract(p)-vec2f(0.5);
    var id: f32 = abHash(vec2i(cell));
    var offset: vec2f = vec2f(0.063*sin(a+id*17.3),0.16*cos(a+0.38*cell.x+id));
    var sizeV: f32 = softness*(0.04+0.11*id)*(0.81+0.38*sin(2.0*a+0.42*cell.y+6.3*id));
    return abPulse((u-offset)/sizeV)*smoothstep(0.48,0.96,id);
}
fn abSwirl(p: vec2f, a: f32, power: f32) -> vec2f {
    var m: f32 = dot(p,p);
    return abRotate(p,(power+0.34*sin(a-5.8*m+1.6*p.y))/(1.0+m*4.21));
}
fn scene(p: vec2f, cyclePhase: f32) -> vec4f {
    var A: vec3f = vec3f(0.01112,0.00120,0.02185);
    var B: vec3f = vec3f(0.15471,0.02571,0.15165);
    var C: vec3f = vec3f(0.89282,0.11712,0.05113);
    var D: vec3f = vec3f(0.00025,0.57115,0.51595);
    var E: vec3f = vec3f(0.98538,0.91381,0.58251);
    let t = cyclePhase - (-1.53*p.y+1.22*sin(2.0*p.x))*0.725;
    var l: vec2f = vec2f(0.41*sin(2.0*t+1.36*p.y),0.52*sin(t+0.82*p.x+1.64*p.y));
    var gain: f32 = 0.54+0.92*form;
    var soft: f32 = 0.58+0.84*spread;
    var q: vec2f = p*(0.82+0.36*form);
    var ink: vec4f = vec4f(A,0.8);
    q = abRotate(p-vec2f(-0.11000,0.06000),0.56000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q += abCurl(q*1.60000,t)*(0.26000*gain);
    {
        var rel: vec2f = abRotate(q-vec2f((-0.27+0.22*l.x),-0.11000),0.40000)/(vec2f(0.31000,0.43000)*soft);
        var energy: f32 = 0.97000*abPulse(rel);
        ink = abGlow(ink,C,energy,0.38000);
    }
    {
        var rel: vec2f = abRotate(q-vec2f((0.18-0.13*l.x),0.08000),0.29000)/(vec2f(0.34000,0.51000)*soft);
        var energy: f32 = 0.98000*abPulse(rel);
        ink = abGlow(ink,D,energy,0.38000);
    }
    {
        var delta: f32 = q.x+0.19*sin(q.y*3.2+t);
        var w: f32 = 0.03400*soft;
        var radiance: f32 = 0.67000*abVelvet(delta,w);

        ink = abGlow(ink,E,radiance,0.40000);
    }
    q = abRotate(p-vec2f(0.16000,-0.17000),0.00000)*1.00000*((0.89+0.11*gain)/(0.77+0.23*soft));
    q = abSwirl(q,t,0.72000*gain);
    {
        var s: vec2f = q*2.47000;
        var cloud: f32 = abFog(s+gain*abCurl(s*0.66,t)*1.46,-t);
        var vapor: vec3f = abShade((cloud-0.48)*1.94+0.5,A,C,B);
        ink = abOver(ink,vapor,0.63000*(smoothstep(-0.01,0.51,q.y)),0.78-cloud*0.55);
    }
    {
        var motes: f32 = abDust(q*21.00000,t,soft)*(abPulse(q*2.91));
        ink = abGlow(ink,E,motes*0.68000*detail,0.26000);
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
