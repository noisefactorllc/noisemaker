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

fn rvRot(a: vec2f, b: f32) -> vec2f {
    return vec2f(a.x*cos(b)-a.y*sin(b),a.x*sin(b)+a.y*cos(b));
}
fn rvYaw(a: vec3f, b: f32) -> vec3f {
    var d: vec2f = rvRot(a.xz,b);
    return vec3f(d.x,a.y,d.y);
}
fn rvRoll(a: vec3f, b: f32) -> vec3f {
    return vec3f(rvRot(a.xy,b),a.z);
}
fn rvTip(a: vec3f, b: f32) -> vec3f {
    return vec3f(a.x,rvRot(a.yz,b));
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
    let q: vec3u = p.yzx + vec3u(321954784u);
    let d: u32 = phaseProduct(p.x, q.x) + phaseProduct(p.y, q.y) + phaseProduct(p.z, q.z);
    return f32(phaseProduct(p.x + p.y + d + d, p.z + d) & 16777215u) / 16777216.0;
}

fn latticePhase(cell: vec2i) -> vec3u {
    let key: vec3u = vec3u(15259213u, 16571863u, 15707501u);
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

fn rvRand(cell: vec2i) -> f32 {
    return phaseMix(latticePhase(cell));
}

// Keep the skyline on its own fractional row, distinct from window lights.
fn cityHeightSample(block: i32) -> f32 {
    var p: vec3u = latticePhase(vec2i(block, 0));
    p.y = 9130688u;
    return phaseMix(p);
}
fn rvNoise(a: vec2f) -> f32 {
    var u: vec2f = floor(a);
    var v: vec2f = fract(a);
    var w: vec2f = v*v*(vec2f(3.0)-v*2.0);
    let loPhase = latticePhase(vec2i(u));
    let hiPhase = latticePhase(vec2i(u) + vec2i(1));
    var l: f32 = mix(phaseMix(loPhase),phaseMix(vec3u(hiPhase.x, loPhase.y, hiPhase.z)),w.x);
    var h: f32 = mix(phaseMix(vec3u(loPhase.x, hiPhase.y, loPhase.z)),phaseMix(hiPhase),w.x);
    return mix(l,h,w.y);
}
fn rvFbm(a: vec2f) -> f32 {
    return 0.54*rvNoise(a)+0.26*rvNoise(a*2.11)+0.13*rvNoise(a*4.27)+0.07*rvNoise(a*8.27);
}
fn rvJoin(a: vec2f, b: vec2f) -> vec2f {
    if(a.x<b.x){return a;}
    return b;
}
fn rvBox(a: vec3f, e: vec3f) -> f32 {
    var d: vec3f = abs(a)-e;
    return length(max(d,vec3f(0.0)))+min(max(d.x,max(d.y,d.z)),0.0)-0.002;
}
fn rvDrum(a: vec3f, r: f32, h: f32) -> f32 {
    return max(length(a.xz)-r,abs(a.y)-h);
}
fn rvArch(a: vec3f, r: f32, w: f32, d: f32) -> f32 {
    var h: f32 = length(vec2f(a.x,max(0.0,a.y)));
    return max(abs(h-r)-w,abs(a.z)-d)-0.025;
}

fn rvLight(t: f32) -> vec3f {
    return normalize(vec3f(0.2400+0.088*sin(t),0.4100+0.052*cos(t),-0.82));
}
fn rvSky(d: vec3f, t: f32) -> vec3f {
    var upper: vec3f = vec3f(0.0084,0.0033,0.1087);
    var rim: vec3f = vec3f(0.5114,0.2508,0.5924);
    var key: vec3f = vec3f(0.9490,0.7742,0.5924);
    var accent: vec3f = vec3f(0.1062,0.7893,1.0000);
    var side: f32 = 1.0000;
    var h: f32 = max(0.0,d.y);
    var sky: vec3f = mix(rim,upper,smoothstep(0.0,0.58,h));
    var u: vec2f = d.xz*3.12/(h+0.39)+vec2f(sin(t),cos(t))*0.47;
    var cloud: f32 = rvFbm(u*vec2f(0.56,1.57));
    sky += key*smoothstep(0.54,0.72,cloud)*(detail*0.223+0.057);
    var stars: vec2f = vec2f(d.x+0.17*d.z,d.y)*122.0;
    var speck: f32 = max(0.0,1.0-length(fract(stars)-vec2f(0.5))*4.0);
    sky += vec3f(speck*step(0.979,rvRand(vec2i(floor(stars))))*smoothstep(0.06,0.61,h)*detail);
    var beam: f32 = max(0.0,dot(d,rvLight(t)));
    sky += key*(0.32*pow(beam,19.0)+0.27*pow(beam,203.0)+3.64*smoothstep(0.9972,0.9978,beam));

    var district: f32 = 36.0*atan2(d.x,-d.z+0.00001);
    var block: f32 = floor(district);
    var hCity: f32 = 0.033+0.20*pow(cityHeightSample(i32(block)),2.8);
    var bright: f32 = step(0.68,rvRand(vec2i(vec2f(block,floor(105.0*h)))));
    var towerCol: vec3f = 0.52*upper+rim*0.09+accent*bright*0.29*step(0.5,fract(district*3.0))*step(0.49,fract(h*105.0));
    sky = mix(towerCol,sky,smoothstep(hCity-0.003,hCity+0.004,h));

    var azimuth: f32 = atan2(d.x,-d.z+0.00001);
    var peak: f32 = 0.0760*(0.31+1.15*rvFbm(vec2f(azimuth*7.82+8.37,4.54)));
    var crag: f32 = rvNoise(vec2f(d.x*93.1+21.1*h,d.z*23.6));
    var mountains: vec3f = upper*0.55+rim*(0.12+0.14*crag);
    mountains += 0.19*key*smoothstep(peak-0.029,peak+0.014,h+crag*0.014);
    sky = mix(mountains,sky,smoothstep(peak-0.0031,peak+0.0031,h));
    var nearHill: f32 = 0.0479*rvFbm(d.xz*9.47);
    sky = mix(upper*0.24+rim*0.085,sky,smoothstep(nearHill-0.005,nearHill+0.005,h));
    return mix(rim*0.35,sky,smoothstep(-0.045,0.015,d.y));
}
fn rvSet(world: vec3f, t: f32) -> vec2f {
    var lift: f32 = 0.75+0.5*form;
    var q: vec3f = vec3f(world.x,world.y/lift,world.z);
    var best: vec2f = vec2f(65.0,0.0);
    var u: vec2f = q.xz;
    var contour: f32 = 0.74*sin(u.x*0.58+0.33*sin(u.y*0.6))*sin(0.44*u.y)+0.82*rvNoise(u*0.42)-0.70;
    best = vec2f((q.y-contour)*0.7000,12.0000);
    var w1: vec3f = rvTip(rvYaw(q-vec3f(-1.5000,(2.43+0.38*sin(t)),-1.1000),(0.26*sin(t))),0.1100);
    var w2: vec3f = w1-vec3f(0.0000,1.2600,0.0000);
    best = rvJoin(best,vec2f(rvBox(w2,vec3f(1.6100,0.2200,0.4200))-0.0280,2.0000));
    var section3: f32 = clamp(floor(w1.x/3.2200+0.5000+0.5)-0.5000,-0.5000,0.5000);
    var w3: vec3f = w1;
    w3.x -= section3*3.2200;
    best = rvJoin(best,vec2f(rvBox(w3,vec3f(0.2100,1.2600,0.4200))-0.0280,2.0000));
    var w4: vec3f = w1-vec3f(0.0000,-1.1500,0.0000);
    best = rvJoin(best,vec2f(rvBox(w4,vec3f(1.7400,0.1700,1.4400))-0.0280,11.0000));
    var w5: vec3f = w1-vec3f(-0.2900,-0.3700,0.1700);
    best = rvJoin(best,vec2f(length(w5)-0.6300,7.0000));
    var w6: vec3f = rvYaw(q-vec3f(-5.0000,0.0000,-5.0000),0.2800);
    var section7: f32 = clamp(floor(w6.x/2.7200+3.5000+0.5)-3.5000,-3.5000,3.5000);
    var w7: vec3f = w6;
    w7.x -= section7*2.7200;
    best = rvJoin(best,vec2f(rvDrum(w7,0.4100,2.3100)-0.0250,3.0000));
    var w8: vec3f = w7-vec3f(0.0000,2.3100,0.0000);
    best = rvJoin(best,vec2f(rvDrum(w8,0.4961,0.1400)-0.0250,1.0000));
    var w9: vec3f = w7-vec3f(0.0000,2.4800,0.0000);
    best = rvJoin(best,vec2f(length(vec2f(length(w9.xz)-0.4100,w9.y))-0.0440,6.0000));
    var w10: vec3f = q-vec3f(3.0000,0.2500,0.0000);
    best = rvJoin(best,vec2f(rvBox(w10,vec3f(1.1000,0.2700,6.0000))-0.0280,11.0000));
    return vec2f(best.x*min(1.0,lift),best.y);
}
fn rvTrace(eye: vec3f, ray: vec3f, t: f32, limitD: f32, budget: i32) -> vec2f {
    var dist: f32 = 0.022;
    for(var stepN: i32 =0;stepN<92;stepN++){
        if(stepN>=budget || dist>limitD){break;}
        var cell: vec2f = rvSet(eye+ray*dist,t);
        if(cell.x<0.0016+dist*0.00049){return vec2f(dist,cell.y);}
        dist += cell.x*0.92;
    }
    return vec2f(80.0,0.0);
}
fn rvNormal(q: vec3f, t: f32, dist: f32) -> vec3f {
    var a: vec3f = vec3f(1.0,-1.0,-1.0);
    var b: vec3f = vec3f(-1.0,-1.0,1.0);
    var c: vec3f = vec3f(-1.0,1.0,-1.0);
    var d: vec3f = vec3f(1.0);
    var h: f32 = 0.0026+0.00038*dist;
    var v: vec3f = a*rvSet(q+a*h,t).x+b*rvSet(q+b*h,t).x;
    v += c*rvSet(q+c*h,t).x+d*rvSet(q+d*h,t).x;
    return normalize(v+vec3f(0.00001,0.0,0.0));
}

fn rvSurface(q: vec3f, d: vec3f, normV: vec3f, code: f32, t: f32, dist: f32, quality: f32) -> vec3f {
    var rock: vec3f = vec3f(0.1304,0.0846,0.2468);
    var key: vec3f = vec3f(0.9490,0.7742,0.5924);
    var glow: vec3f = vec3f(0.1062,0.7893,1.0000);
    var ivory: vec3f = vec3f(0.92,0.81,0.67);
    var albedo: vec3f = rock;
    var emission: vec3f = vec3f(0.0);
    var gloss: f32 = 0.06;
    var fall: f32 = 1.0-smoothstep(10.0,38.0,dist);
    var coord: vec2f = vec2f(q.x+0.57*q.z,q.y+q.z*0.36);
    var grain: f32 = rvNoise(coord*62.7)-0.5;
    var marble: f32 = rvFbm(coord*1.5);
    var vein: f32 = 0.5+0.5*sin(15.0*coord.y+12.0*marble);
    var fresnel: f32 = pow(1.0-abs(clamp(dot(d,normV),-1.0,1.0)),3.0);
    if(code==1.0){albedo = vec3f(0.91,0.45,0.107);gloss=0.54;}
    if(code==2.0){albedo = ivory*(0.72+0.26*marble);gloss=0.12;}
    if(code==3.0){albedo = 0.22*rock+vec3f(0.027);gloss=0.057;}
    if(code==4.0){albedo = vec3f(0.64,0.71,0.89);gloss=0.87;}
    if(code==5.0){albedo = vec3f(0.019,0.01,0.038);gloss=0.35;}
    if(code==6.0){albedo = glow;emission = glow*(2.17+0.62*cos(t+q.y*2.3));}
    if(code==7.0){albedo = vec3f(0.81,0.042,0.012);gloss=0.28;}
    if(code==8.0){albedo = vec3f(0.025,0.115,0.47);gloss=0.58;}
    if(code==9.0){
        var facade: vec2f = vec2f(q.x+q.z,q.y)*vec2f(5.6,4.53);
        var grid: vec2f = abs(fract(facade)-vec2f(0.5));
        var pane: f32 = 1.0-smoothstep(0.25,0.37,max(grid.x,grid.y));
        var occupied: f32 = step(0.49,rvRand(vec2i(floor(facade))));
        albedo = vec3f(0.029,0.05,0.082);
        gloss = 0.16+0.18*pane;
        emission = mix(key,glow,0.38)*occupied*pane*fall;
    }
    if(code==10.0){albedo=vec3f(0.02,0.44,0.28);gloss=0.43;}
    if(code==11.0){
        var tiling: vec2f = abs(fract(q.xz*0.77)-vec2f(0.5));
        var seam: f32 = smoothstep(0.464,0.5,max(tiling.x,tiling.y))*fall;
        albedo = mix(rock,ivory,0.17*marble)*(1.0-seam*0.77);
        gloss = 0.17*(1.0-seam);
    }
    if(code==12.0){
        var frost: f32 = smoothstep(0.48,0.88,normV.y+0.27*marble-0.19);
        albedo = rock*(0.41+0.52*marble+0.35*frost);
        albedo *= 0.66+0.59*rvNoise(vec2f(0.18*q.x,5.72*q.y+0.48*q.z));
        albedo += ivory*frost*0.053*vein*detail;
        gloss = 0.001;
    }
    if(code==13.0){
        var gap: f32 = smoothstep(0.23,0.67,abs(cos(27.0*q.y+0.28*coord.x)));
        albedo = mix(rock,ivory,0.42)*(0.42+0.58*gap);
        gloss = 0.22+0.25*gap;
    }
    if(code==14.0){albedo=mix(rock,ivory,0.25+0.39*vein);gloss=0.11;}
    if(code==15.0){albedo=mix(vec3f(0.025,0.12,0.4),glow,step(0.82,cos(9.1*q.y)));gloss=0.28;}
    albedo *= 1.0+detail*fall*grain*0.22;
    var sun: vec3f = rvLight(t);
    var fillV: vec3f = normalize(vec3f(-0.6500,0.68,0.41));
    var reflected: vec3f = reflect(d,normV);
    var contact: f32 = clamp(0.39+2.26*rvSet(q+normV*0.31,t).x,0.27,1.0);
    var shadow: f32 = 1.0;
    if(quality>0.5 && dot(normV,sun)>0.01){
        var marchD: f32 = 0.044;
        for(var s: i32 =0;s<11;s++){
            var sdf: f32 = rvSet(q+normV*0.027+sun*marchD,t).x;
            shadow = min(shadow,7.8*sdf/marchD);
            marchD += clamp(sdf,0.029,1.54);
            if(shadow<0.036 || marchD>7.0){break;}
        }
    }
    shadow = clamp(shadow,0.0,1.0);
    var skylight: vec3f = mix(vec3f(0.5114,0.2508,0.5924),vec3f(0.97,0.92,1.0),0.41);
    var diffuse: vec3f = skylight*(0.186+0.119*normV.y+0.59*max(0.0,dot(normV,fillV)));
    diffuse += key*(1.7*max(0.0,dot(sun,normV))*shadow);
    var env: vec3f = rvSky(reflected,t);
    env = mix(rock*(0.15+0.58*marble),env,smoothstep(-0.3,0.0,reflected.y));
    var strip: f32 = exp(-37.0*abs(dot(reflected,vec3f(0.22,1.0,0.18))-0.44));
    var spec: f32 = pow(max(0.0,dot(reflected,sun)),96.0)*shadow*3.4;
    var paint: vec3f = mix(albedo*diffuse,env*(albedo*0.81+vec3f(0.33)),gloss);
    paint += gloss*(0.72*strip*ivory+spec*key);
    paint += fresnel*gloss*key*0.26;
    return paint*contact*(0.52+lighting*0.87)+emission;
}
fn rvFog(rgb: vec3f, dist: f32, h: f32) -> vec3f {
    var haze: f32 = 1.0-exp(-max(0.0,dist-2.6)*0.0360*clamp(1.0-h*0.09,0.33,1.51));
    return mix(rgb,vec3f(0.5114,0.2508,0.5924)*0.36,max(haze,smoothstep(26.0,49.0,dist)));
}

fn rvWater(pos: vec3f, ray: vec3f, t: f32, dist: f32) -> vec3f {
    var fall: f32 = 1.0-smoothstep(3.1,18.0,dist);
    var swell: f32 = fall*(sin(pos.z*4.1+0.72*cos(pos.x*2.1+t)+2.0*t)+0.39*sin(pos.x*3.1-pos.z*7.21+t));
    var fold: f32 = fall*sin(pos.x*4.3+pos.z*1.4+t);
    var normV: vec3f = normalize(vec3f(0.26*fold*fall,1.0,swell*fall)*vec3f(0.0020,1.0,0.0010));
    var bounced: vec3f = reflect(ray,normV);
    var reflection: vec3f = rvSky(bounced,t);
    var hit: vec2f = rvTrace(pos+vec3f(0.0,0.024,0.0),bounced,t,28.0,39);
    if(hit.y>0.0){
        var p: vec3f = pos+bounced*hit.x+vec3f(0.0,0.024,0.0);
        var n: vec3f = rvNormal(p,t,hit.x);
        reflection = rvFog(rvSurface(p,bounced,n,hit.y,t,dist+hit.x,0.0),hit.x,p.y);
    }
    var glint: f32 = pow(max(0.0,dot(rvLight(t),bounced)),111.0);
    var fresnel: f32 = pow(1.0-clamp(dot(-ray,normV),0.0,1.0),3.0);
    var margin: f32 = rvSet(pos,t).x;
    var foam: f32 = 1.0-smoothstep(0.02,0.11+0.048*swell,margin);
    var liquid: vec3f = vec3f(0.0478,0.0060,0.1332)*(0.74+0.16*fold+0.09*swell);
    liquid = mix(liquid,reflection,0.7700+0.14*fresnel);
    liquid += vec3f(0.9490,0.7742,0.5924)*(glint*0.54+foam*0.0000);

    return liquid;
}
fn scene(p: vec2f, t: f32) -> vec4f {
    var eye: vec3f = vec3f(4.8200,2.6500,6.1000)+vec3f(0.39*sin(t),0.18*sin(2.0*t),0.66*cos(t));
    var focusV: vec3f = vec3f(-0.8200,1.3200,-1.0000)+vec3f(0.14*sin(t),0.14*sin(t+0.84),0.0);
    var forwardV: vec3f = normalize(focusV-eye);
    var rightV: vec3f = normalize(cross(forwardV,vec3f(0.0,1.0,0.0)));
    var upV: vec3f = cross(rightV,forwardV);
    var uv: vec2f = rvRot(p,0.0700+0.0120*sin(t));
    var ray: vec3f = normalize(forwardV*(1.0200*(0.78+0.44*spread))+uv.x*rightV+uv.y*upV);
    if (rigChanged()) {
        var rigRoll: f32 = 0.0700+0.0120*sin(t);
        var rigRight: vec3f = cos(rigRoll) * rightV + sin(rigRoll) * upV;
        var rigUp: vec3f = cos(rigRoll) * upV - sin(rigRoll) * rightV;
        eye = rigOrigin(eye, rigRight, rigUp, forwardV, length(focusV - eye));
        var rigAxial: vec3f = forwardV * dot(ray, forwardV);
        ray = rigDirection(normalize(rigAxial + (ray - rigAxial) * rigFov()), rigRight, rigUp, forwardV);
    }
    var limitD: f32 = 52.0;
    if(ray.y < -0.0001){limitD=min(limitD,-eye.y/ray.y);}
    if (rigChanged()) {
        if (limitD <= 0.0) { limitD = 52.0; }
    }
    var hit: vec2f = rvTrace(eye,ray,t,limitD,92);
    var rgb: vec3f = vec3f(0.0);
    var depthV: f32 = 0.98;
    if(hit.y>0.0){
        var pos: vec3f = eye+hit.x*ray;
        var n: vec3f = rvNormal(pos,t,hit.x);
        rgb = rvFog(rvSurface(pos,ray,n,hit.y,t,hit.x,1.0),hit.x,pos.y);
        depthV = 0.074+0.74*hit.x/(hit.x+length(eye-focusV));
    }else if(limitD<51.0){
        rgb = rvFog(rvWater(eye+ray*limitD,ray,t,limitD),limitD,0.0);
        depthV = 0.074+0.74*limitD/(limitD+length(eye-focusV));
    }else{
        rgb = rvSky(ray,t);
    }
    var vignette: f32 = max(0.64,1.0-0.23*dot(p,p));
    var col: vec3f = max(vec3f(0.0),rgb)*vignette;
    if (nmExtendedColor) { return vec4f(pow(vec3f(1.0)-exp(-1.33*col),vec3f(0.56)) + nmHighlight(1.33 * col), depthV); }
    return vec4f(pow(vec3f(1.0)-exp(-1.33*col),vec3f(0.56)),depthV);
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
