"use client";

import { useEffect, useRef } from "react";
import type { BgTheme } from "@/lib/settings";

let pulseTarget = 0;
/** Flash the background (line clears etc). */
export function bgPulse(strength: number) {
  pulseTarget = Math.min(2.2, pulseTarget + strength);
}

const VERT = `attribute vec2 p; void main(){ gl_Position = vec4(p,0.,1.); }`;

const COMMON = `
precision highp float;
uniform vec2 uRes; uniform float uTime; uniform float uPulse; uniform float uInt;
float h11(float n){ return fract(sin(n)*43758.5453123); }
float h21(vec2 p){ p = fract(p*vec2(123.34,456.21)); p += dot(p,p+45.32); return fract(p.x*p.y); }
float noise(vec2 x){ vec2 i=floor(x), f=fract(x); f=f*f*(3.-2.*f);
  float a=h21(i), b=h21(i+vec2(1,0)), c=h21(i+vec2(0,1)), d=h21(i+vec2(1,1));
  return mix(mix(a,b,f.x),mix(c,d,f.x),f.y); }
float fbm(vec2 p){ float v=0., a=.5; mat2 m=mat2(1.6,1.2,-1.2,1.6); for(int i=0;i<5;i++){ v+=a*noise(p); p=m*p; a*=.5;} return v; }
float stars(vec2 uv, float dens){ vec2 g = uv*dens; vec2 id=floor(g); vec2 f=fract(g)-.5; float r=h21(id);
  vec2 o = vec2(h21(id+3.1),h21(id+7.7))-.5; float d=length(f-o*.7);
  float tw = .6+.4*sin(uTime*(1.+r*3.)+r*40.);
  return smoothstep(.06*r+.005,0.,d)*step(.82,r)*tw; }
float squares(vec2 uv, float scale, float speed, float seed){
  vec2 g = uv*scale; g.y += uTime*speed; vec2 id=floor(g); vec2 f=fract(g);
  float r = h21(id+seed); if(r<.72) return 0.;
  vec2 c = vec2(.25+.5*h21(id+seed+1.), .25+.5*h21(id+seed+2.));
  float s = .08+.14*h21(id+seed+4.);
  vec2 d = abs(f-c)-s; float box = max(d.x,d.y);
  float fill = smoothstep(.02,-.02,box)*.35 + smoothstep(.015,0.,abs(box+.03))*.5;
  float tw = .5+.5*sin(uTime*.6+r*30.);
  return fill*tw; }
// slow "camera": gentle drifting pan + breathing zoom, with a tiny punch-in on line clears
vec2 cam(vec2 uv){
  float t = uTime;
  float z = 1.08 + .05*sin(t*.06) + uPulse*.015;
  vec2 o = vec2(.035*sin(t*.045), .022*sin(t*.033 + 1.3));
  return (uv - .5)/z + .5 + o;
}
vec3 aces(vec3 x){ return clamp((x*(2.51*x+.03))/(x*(2.43*x+.59)+.14),0.,1.); }
`;

const THEMES: Record<Exclude<BgTheme, "off">, string> = {
  dusk: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 top = vec3(.07,.06,.13), mid=vec3(.42,.2,.22), low=vec3(.95,.52,.3);
  vec3 col = mix(low, mid, smoothstep(.15,.55,uv.y)); col = mix(col, top, smoothstep(.5,1.,uv.y));
  // sun glow
  vec2 sp = vec2(.62*ar,.33); float sd = length(p-sp);
  col += vec3(1.,.6,.35)*exp(-sd*5.)*.55 + vec3(1.,.8,.6)*exp(-sd*22.)*.6;
  // drifting high clouds
  float cl = fbm(vec2(p.x*1.4+uTime*.008, p.y*5.)); col += vec3(.9,.5,.45)*smoothstep(.55,.85,cl)*.18*smoothstep(.35,.75,uv.y);
  col += stars(p+vec2(uTime*.002,0.), 90.)*smoothstep(.55,1.,uv.y)*.9;
  // mountain layers
  for(int i=0;i<4;i++){
    float fi=float(i); float sc = 1.2+fi*.9; float off = uTime*(.004+fi*.006);
    float h = .42-fi*.085 + .16*fbm(vec2(p.x*sc+off+fi*7.3, fi*3.1)) + .05*noise(vec2(p.x*sc*6.+off*4., fi));
    float m = smoothstep(h+.002, h-.002, uv.y);
    vec3 mc = mix(vec3(.22,.12,.2), vec3(.03,.025,.06), fi/3.);
    float fog = exp(-(h-uv.y)*6.)*(.35-fi*.07);
    mc += vec3(.9,.45,.35)*fog;
    col = mix(col, mc, m);
  }
  col += squares(p, 7., .05, 1.)*vec3(1.,.75,.6)*.16;
  col += squares(p, 4., .03, 9.)*vec3(1.,.8,.7)*.12;
  col *= 1.+uPulse*.35; col += vec3(1.,.7,.5)*uPulse*.05;
  float vig = smoothstep(1.25,.35,length((uv-.5)*vec2(ar*.9,1.)));
  col *= mix(.55,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*1.15),1.);
}`,
  aurora: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(.01,.03,.06), vec3(.02,.06,.12), uv.y);
  col += stars(p, 120.)*.9 + stars(p+3., 60.)*.6;
  vec3 acc = vec3(0.);
  for(int i=0;i<3;i++){
    float fi=float(i);
    float x = p.x*(.8+fi*.35) + uTime*(.02+fi*.01);
    float y0 = .62 + fi*.07 + .12*sin(x*1.7+fi) + .08*(fbm(vec2(x*1.5, uTime*.05+fi))-.5);
    float d = uv.y - y0;
    float curtain = exp(-d*d*(d>0.? 18.:220.));
    float rays = .55+.45*fbm(vec2(x*9., uv.y*1.5 - uTime*.25));
    vec3 c = mix(vec3(.1,1.,.6), vec3(.5,.3,1.), fi*.45 + .3*sin(x+uTime*.1));
    acc += c*curtain*rays*(.55-fi*.12);
  }
  col += acc*(1.+uPulse*.8);
  float h = .2 + .12*fbm(vec2(p.x*1.3, 2.)) ;
  float m = smoothstep(h+.003,h-.003,uv.y);
  col = mix(col, vec3(.005,.01,.02)+acc*.05, m);
  col += squares(p, 6., .035, 3.)*vec3(.5,1.,.85)*.1;
  float vig = smoothstep(1.3,.3,length((uv-.5)*vec2(ar*.9,1.))); col*=mix(.5,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*1.3),1.);
}`,
  abyss: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(.0,.02,.05), vec3(.02,.16,.24), pow(uv.y,1.6));
  // caustics
  vec2 q = p*3.; float t=uTime*.07;
  float c = 0.;
  for(int i=0;i<3;i++){ float fi=float(i); q += vec2(sin(q.y*1.3+t+fi), cos(q.x*1.1-t*1.3+fi))*.5; c += abs(sin(q.x+q.y)); }
  c = pow(1.-abs(c/3.-.5)*2., 6.);
  col += vec3(.2,.7,.8)*c*.25*smoothstep(.2,1.,uv.y);
  // god rays
  float ang = (p.x - .5*ar)/(1.25-uv.y);
  float rays = fbm(vec2(ang*3.+uTime*.01, uTime*.018));
  col += vec3(.25,.6,.7)*pow(rays,3.)*.5*pow(uv.y,2.);
  // bubbles / squares rising
  col += squares(p, 9., .035, 5.)*vec3(.4,.9,1.)*.18;
  col += squares(p, 5., .02, 11.)*vec3(.5,.9,1.)*.12;
  float vig = smoothstep(1.3,.3,length((uv-.5)*vec2(ar*.9,1.))); col*=mix(.45,1.,vig);
  col *= 1.+uPulse*.5;
  gl_FragColor = vec4(aces(col*uInt*1.25),1.);
}`,
  nebula: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y)-vec2(.5*ar,.5);
  float a = uTime*.01; p = mat2(cos(a),-sin(a),sin(a),cos(a))*p;
  vec3 col = vec3(.01,.008,.025);
  float n1 = fbm(p*2.2+vec2(uTime*.01,0.));
  float n2 = fbm(p*3.5-vec2(0.,uTime*.012)+n1*1.5);
  col += vec3(.45,.12,.6)*pow(n2,2.5)*1.4;
  col += vec3(.05,.45,.6)*pow(fbm(p*1.6+n2*2.+5.),3.)*1.4;
  col += vec3(1.,.4,.5)*pow(n1*n2,3.)*1.2;
  col += stars(p+5., 140.) + stars(p+1., 70.)*.8;
  col += squares(p+2., 6., .02, 7.)*vec3(.8,.6,1.)*.1;
  col *= 1.+uPulse*.6;
  float vig = smoothstep(1.2,.2,length(p*vec2(.9,1.))); col*=mix(.5,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*0.8),1.);
}`,
  daybreak: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(1.,.86,.74), vec3(.58,.76,.95), smoothstep(.18,.95,uv.y));
  vec2 sp = vec2(.28*ar,.4); float sd = length(p-sp);
  col += vec3(1.,.88,.66)*exp(-sd*3.5)*.4 + vec3(1.,.97,.9)*exp(-sd*28.)*.5;
  float c = fbm(vec2(p.x*1.1 - uTime*.006, p.y*2.6) + .6*fbm(p*2.1 + uTime*.008));
  col = mix(col, vec3(1.,.98,.96), smoothstep(.55,.82,c)*.55*smoothstep(.35,.85,uv.y));
  for(int i=0;i<4;i++){
    float fi=float(i);
    float h = .36-fi*.075 + .13*fbm(vec2(p.x*(1.+fi*.7)+fi*5.3+uTime*(.002+fi*.003), fi*2.1));
    float m = smoothstep(h+.002,h-.002,uv.y);
    vec3 hc = mix(vec3(.76,.8,.92), vec3(.33,.47,.6), fi/3.);
    hc = mix(hc, vec3(1.,.9,.82), .3*(1.-fi/3.)*exp(-(h-uv.y)*5.));
    col = mix(col, hc, m);
  }
  col += squares(p, 6., .03, 2.)*vec3(1.)*.09;
  col *= 1.+uPulse*.12;
  gl_FragColor = vec4(min(col*uInt*1.08, vec3(1.)),1.);
}`,
  blossom: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(1.,.8,.86), vec3(.84,.78,.98), clamp(uv.y + .08*sin(uv.x*3.+uTime*.05),0.,1.));
  col += vec3(1.,.95,.9)*exp(-length(p-vec2(.75*ar,.85))*2.5)*.25;
  for(int i=0;i<3;i++){
    float fi=float(i);
    vec2 g = p*(2.5+fi*2.) + vec2(uTime*.015*(fi+1.), -uTime*.02*(fi+1.));
    vec2 id=floor(g); vec2 f=fract(g)-.5; float r=h21(id+fi*13.);
    vec2 o=(vec2(h21(id+1.),h21(id+2.))-.5)*.5; float d=length(f-o); float sz=.12+.18*r;
    col += vec3(1.,.97,.99)*smoothstep(sz, sz*.6, d)*step(.62,r)*(.16-fi*.03);
  }
  for(int i=0;i<2;i++){
    float fi=float(i);
    vec2 g = p*(4.5+fi*3.);
    g.y += uTime*(.22+fi*.08);
    g.x += sin(g.y*.6+uTime*.4+fi)*.35;
    vec2 id=floor(g); vec2 f=fract(g)-.5; float r=h21(id+fi*7.);
    float a = uTime*(r-.5)*2.5 + r*20.;
    f = mat2(cos(a),-sin(a),sin(a),cos(a))*f;
    float petal = smoothstep(.15,.1,length(f*vec2(1.,2.1)))*step(.72,r);
    col = mix(col, vec3(1.,.62,.76), petal*.75);
  }
  col *= 1.+uPulse*.12;
  gl_FragColor = vec4(min(col*uInt*1.08, vec3(1.)),1.);
}`,
  lagoon: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  float t = uTime*.05;
  vec2 q = p*2.4; float c = 0.;
  for(int i=0;i<3;i++){ float fi=float(i); q += vec2(sin(q.y*1.3+t+fi), cos(q.x*1.1-t*1.2+fi))*.45; c += abs(sin(q.x+q.y)); }
  c = pow(1.-abs(c/3.-.5)*2., 5.);
  vec3 base = mix(vec3(.12,.6,.7), vec3(.4,.86,.84), fbm(p*1.4+vec2(t*.4,0.)));
  base = mix(base, vec3(.88,.86,.7), smoothstep(.58,.78,fbm(p*.9+3.+t*.1))*.45);
  vec3 col = base + vec3(.85,1.,1.)*c*.32;
  col += squares(p, 7., .015, 4.)*vec3(1.)*.07;
  float vig = smoothstep(1.4,.3,length((uv-.5)*vec2(ar*.9,1.))); col *= mix(.8,1.,vig);
  col *= 1.+uPulse*.15;
  gl_FragColor = vec4(min(col*uInt*1.05, vec3(1.)),1.);
}`,
  glacier: `
float tri(float x){ return abs(fract(x)-.5)*2.; }
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(.9,.95,.99), vec3(.56,.72,.9), smoothstep(.2,1.,uv.y));
  float rib = exp(-pow((uv.y - .82 - .05*sin(p.x*1.5+uTime*.04))*9.,2.));
  col += vec3(.3,.9,.8)*rib*.18*(.6+.4*fbm(vec2(p.x*4.+uTime*.05, 1.)));
  for(int i=0;i<4;i++){
    float fi=float(i);
    float x = p.x*(1.1+fi*.55) + fi*.37 + uTime*.0015*(fi+1.);
    float h = .5-fi*.09 + .16*(1.-tri(x))*(.7+.3*noise(vec2(floor(x),fi))) + .02*fbm(vec2(x*6.,fi));
    float m = smoothstep(h+.002,h-.002,uv.y);
    float lit = step(.5, fract(x));
    vec3 a = mix(vec3(.93,.96,1.), vec3(.5,.64,.8), fi/3.);
    vec3 b = a*vec3(.78,.84,.95);
    vec3 mc = mix(b, a, lit);
    mc = mix(mc, col, .25*(1.-fi/3.));
    col = mix(col, mc, m);
  }
  for(int i=0;i<2;i++){
    float fi=float(i);
    vec2 g = p*(14.+fi*8.); g.y += uTime*(1.2+fi*.5); g.x += sin(g.y*.3+fi)*.5;
    vec2 id=floor(g); vec2 f=fract(g)-.5; float r=h21(id+fi*3.);
    col = mix(col, vec3(1.), smoothstep(.09,.0,length(f-(vec2(r,h21(id+5.))-.5)*.6))*step(.8,r)*.8);
  }
  col *= 1.+uPulse*.12;
  gl_FragColor = vec4(min(col*uInt*1.06, vec3(1.)),1.);
}`,
  fireflies: `
float tri(float x){ return 1.-abs(fract(x)-.5)*2.; }
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec3 col = mix(vec3(.03,.09,.11), vec3(.01,.02,.05), uv.y);
  vec2 mp = vec2(.78*ar,.8); float md = length(p-mp);
  col += vec3(.8,.9,1.)*smoothstep(.055,.05,md)*.8 + vec3(.3,.5,.55)*exp(-md*5.)*.35;
  col += stars(p, 120.)*.6*smoothstep(.5,1.,uv.y);
  for(int i=0;i<4;i++){
    float fi=float(i); float k = 5.+fi*4.; float x = p.x*k + fi*13.7 + uTime*.002*(fi+1.);
    float id = floor(x); float f = fract(x);
    float th = (.12+.16*h11(id*3.1+fi)) * (1.-abs(f-.5)*2.);
    float h = .2 + fi*-.035 + .05*fbm(vec2(p.x*2.,fi)) + th*(1.-fi*.12);
    float m = smoothstep(h+.003,h-.003,uv.y);
    vec3 tc = mix(vec3(.05,.12,.13), vec3(.005,.015,.02), fi/3.);
    col = mix(col, tc, m);
  }
  col += vec3(.2,.4,.4)*exp(-abs(uv.y-.22)*14.)*.12;
  for(int i=0;i<3;i++){
    float fi=float(i);
    vec2 g = p*(4.+fi*2.5) + vec2(fi*7., fi*3.);
    vec2 id = floor(g); vec2 f = fract(g)-.5; float r = h21(id+fi*9.);
    vec2 o = vec2(sin(uTime*(.12+r*.15)+r*20.), cos(uTime*(.1+r*.13)+r*11.))*.32;
    float d = length(f-o);
    float blink = pow(.5+.5*sin(uTime*(.45+r*.7)+r*40.), 6.);
    float glow = exp(-d*d*(520.-fi*120.))*blink*step(.8,r);
    col += vec3(.85,1.,.35)*glow*(1.1-fi*.25)*(1.+uPulse*.8);
    col += vec3(.5,.7,.2)*exp(-d*d*60.)*blink*step(.8,r)*.03;
  }
  float vig = smoothstep(1.3,.3,length((uv-.5)*vec2(ar*.9,1.))); col *= mix(.5,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*1.3),1.);
}`,
  storm: `
// jagged lightning: a random walk of straight segments (x at progress t along the bolt)
float boltX(float t, float x0, float seed, float jag, float bias){
  float fs = clamp(t,0.,.9999)*12.; float si = floor(fs); float f = fract(fs);
  float acc = x0, xa = x0, xb = x0;
  for(int i=0;i<12;i++){
    float fi = float(i);
    float nx = acc + (h11(seed + fi*7.31) - .5)*jag + bias;
    if (fi == si) { xa = acc; xb = nx; }
    acc = nx;
  }
  return mix(xa, xb, f);
}
// distance from p to the bolt running from height y0 down to y1
float boltD(vec2 p, float x0, float y0, float y1, float seed, float jag, float bias){
  float t = (y0 - p.y)/(y0 - y1);
  if (t < 0. || t > 1.) return 1e3;
  float x = boltX(t, x0, seed, jag, bias);
  float x2 = boltX(t + .004, x0, seed, jag, bias);
  float slope = (x2 - x)/(.004*(y0 - y1));
  return abs(p.x - x)/sqrt(1. + slope*slope);
}
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  float tt = floor(uTime*.35);
  float lt = fract(uTime*.35);
  float strike = step(.8, h11(tt)) * smoothstep(0.,.08,lt) * exp(-lt*3.5) + uPulse*.6;
  vec2 q = p*1.6 + vec2(uTime*.004, 0.);
  float c1 = fbm(q + fbm(q*1.7 + uTime*.003));
  float c2 = fbm(q*2.6 - vec2(uTime*.006,0.));
  vec3 col = mix(vec3(.02,.025,.04), vec3(.12,.13,.17), c1);
  col = mix(col, vec3(.2,.21,.26), smoothstep(.5,.8,c2)*.5);
  float lx = (.15 + .7*h11(tt+.5))*ar;
  col += vec3(.6,.65,.85)*strike*(c1*1.3)*exp(-abs(p.x-lx)*1.2);
  float on = step(.8, h11(tt));
  float flick = .55 + .45*step(.45, fract(lt*7.)) ;
  float vis = on * smoothstep(0.,.05,lt) * exp(-lt*4.5) * flick;
  float seed = tt*13.7;
  float d = boltD(p, lx, 1.05, .3, seed, .11, 0.);
  float tb = .22 + .25*h11(seed + 3.);
  float bx0 = boltX(tb, lx, seed, .11, 0.);
  float by0 = 1.05 - tb*.75;
  float dir = h11(seed + 5.) < .5 ? -1. : 1.;
  float db = boltD(p, bx0, by0, by0 - .22, seed + 41., .06, dir*.009);
  float core = exp(-d*d*9e4) + .6*exp(-db*db*1.6e5);
  float glow = exp(-d*28.) + .25*exp(-db*55.);
  col += (vec3(.92,.95,1.)*core + vec3(.45,.5,.85)*glow*.35) * vis;
  float hz = .3 + .04*fbm(vec2(p.x*3., 4.));
  col = mix(col, vec3(.01,.012,.02)+strike*.05, smoothstep(hz+.003,hz-.003,uv.y));
  // rain: every column falls at its own speed and phase, so drops never move as one sheet
  float rain = 0.;
  for(int i=0;i<2;i++){
    float fi=float(i);
    float cx = p.x*(70.+fi*45.) + p.y*(9.+fi*4.);
    float cid = floor(cx); float fx = fract(cx);
    float sp = .55 + .5*h11(cid*1.37 + fi*9.1);
    float y = p.y*(1.5+fi*.7) + uTime*sp*(.6-fi*.15) + h11(cid*7.13+fi)*20.;
    float cy = floor(y); float fy = fract(y);
    float on = step(.62, h21(vec2(cid, cy) + fi*3.7));
    float len = .2 + .3*h11(cid + cy*3.1);
    rain += on * smoothstep(.16,0.,abs(fx-.5)) * smoothstep(0.,.04,fy) * smoothstep(len, len*.4, fy) * (.24-fi*.09);
  }
  col += vec3(.55,.6,.7)*rain;
  float vig = smoothstep(1.3,.3,length((uv-.5)*vec2(ar*.9,1.))); col *= mix(.55,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*1.35),1.);
}`,
  ember: `
void main(){
  vec2 uv = cam(gl_FragCoord.xy/uRes); float ar=uRes.x/uRes.y; vec2 p = vec2(uv.x*ar, uv.y);
  vec2 hp = p + vec2(0., .02*(fbm(p*6.+vec2(0.,-uTime*.3))-.5));
  float heat = fbm(vec2(hp.x*2.2, hp.y*3. - uTime*.06) + fbm(hp*3.-uTime*.025));
  float base = exp(-uv.y*3.2);
  vec3 col = vec3(.02,.008,.01);
  col += vec3(1.,.3,.05)*base*heat*1.3*(1.+uPulse*.5);
  col += vec3(.6,.08,.02)*base*.4;
  col += vec3(1.,.6,.2)*pow(base*heat,3.)*1.5;
  for(int i=0;i<3;i++){
    float fi=float(i);
    vec2 g = p*(7.+fi*5.);
    g.y -= uTime*(.32+fi*.18);
    g.x += sin(g.y*.5 + uTime*.3 + fi)*.4;
    vec2 id = floor(g); vec2 f = fract(g)-.5; float r = h21(id+fi*17.);
    vec2 o = (vec2(h21(id+3.), h21(id+8.))-.5)*.6;
    float d = length(f-o);
    float fl = .6+.4*sin(uTime*3.5*r + r*30.);
    float life = smoothstep(1.1, .1, uv.y + r*.4);
    col += vec3(1.,.55,.15)*exp(-d*d*(500.-fi*120.))*step(.78,r)*fl*life*(1.2-fi*.3);
  }
  float vig = smoothstep(1.3,.3,length((uv-.5)*vec2(ar*.9,1.))); col *= mix(.5,1.,vig);
  gl_FragColor = vec4(aces(col*uInt*1.2),1.);
}`,
};

export default function Background({ theme, intensity }: { theme: BgTheme; intensity: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const intRef = useRef(intensity);
  useEffect(() => {
    intRef.current = intensity;
  }, [intensity]);

  useEffect(() => {
    if (theme === "off") return;
    const canvas = ref.current!;
    const gl = canvas.getContext("webgl", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl) return;
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error(gl.getShaderInfoLog(s));
      return s;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERT));
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, COMMON + THEMES[theme]));
    gl.linkProgram(prog);
    gl.useProgram(prog);
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    const loc = gl.getAttribLocation(prog, "p");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    const uRes = gl.getUniformLocation(prog, "uRes");
    const uTime = gl.getUniformLocation(prog, "uTime");
    const uPulse = gl.getUniformLocation(prog, "uPulse");
    const uInt = gl.getUniformLocation(prog, "uInt");

    let raf = 0;
    let pulse = 0;
    let last = performance.now();
    const t0 = last - Math.random() * 100000;
    const resize = () => {
      const s = Math.min(window.devicePixelRatio || 1, 2) * 0.5;
      const w = Math.round(window.innerWidth * s);
      const h = Math.round(window.innerHeight * s);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    };
    resize();
    window.addEventListener("resize", resize);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      pulse += (pulseTarget - pulse) * Math.min(1, dt * 18);
      pulseTarget *= Math.exp(-dt * 2.2);
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (now - t0) / 1000);
      gl.uniform1f(uPulse, pulse);
      gl.uniform1f(uInt, intRef.current);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("resize", resize);
      gl.deleteProgram(prog);
      gl.deleteBuffer(buf);
    };
  }, [theme]);

  if (theme === "off")
    return <div className="fixed inset-0 -z-10" style={{ background: "radial-gradient(ellipse at 50% 30%, #161a2a, #07080d 70%)" }} />;
  return <canvas key={theme} ref={ref} className="bg-fade fixed inset-0 -z-10 h-full w-full" />;
}
