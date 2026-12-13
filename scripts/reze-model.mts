// From the project root: node scripts/reze-model.mts (Node 22.24+).
// Set GLTFPACK to gltfpack 1.3's cli.js for meshopt-compressed web builds.
import * as T from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

// GLTFExporter uses the browser FileReader interface even for binary-only exports.
class BinaryReader {
  result: ArrayBuffer;
  onloadend: () => void;
  async readAsArrayBuffer(blob: Blob) {
    this.result = await blob.arrayBuffer();
    this.onloadend();
  }
}
Object.assign(globalThis, {FileReader: BinaryReader});

// Chestnut hair: base, under-layer, mid shade and a warm gloss streak.
const HAIR=[0x5a3124,0x3a1d16,0x4a271c,0x7f4a32];

function sculpt(outfit: string) {
  const scene = new T.Scene();
  const classic = outfit === "classic";
  const jeans = outfit === "street" || outfit === "shift";
  const apron = outfit === "cafe" || outfit === "shift";
  const sporty = outfit === "sport";
  const pants = jeans ? 0x405582 : sporty ? 0x253452 : 0x67745c;
  const canvasCloth = 0xe3c6ac;
  const leather = 0x93412b;
  const shapes = new Set<T.BufferGeometry>();
  const round = new T.SphereGeometry(1, 18, 12);
  shapes.add(round);
  const paints = new Map<number, T.MeshStandardMaterial>();
  function joint(parent: T.Object3D, x: number, y: number, z = 0) {
    const g = new T.Group();
    g.position.set(x,y,z);
    parent.add(g);
    return g;
  }
  function mesh(parent: T.Object3D, color: number, geometry: T.BufferGeometry) {
    if (!paints.has(color)) paints.set(color, new T.MeshStandardMaterial({ color, roughness: color === 0x332d53 ? .59 : .76 }));
    const m = new T.Mesh(geometry, paints.get(color));
    shapes.add(geometry);
    parent.add(m);
    return m;
  }
  function oval(parent: T.Object3D, color: number, x: number,y: number,z: number,w: number,h: number,d: number) {
    const m = mesh(parent,color,round);
    m.position.set(x,y,z);
    m.scale.set(w,h,d);
    return m;
  }

  // Horizontal elliptical sections, from bottom to top. Offset each centre for curved locks and limbs.
  type Section = [y:number, width:number, depth:number, x?:number, z?:number];
  function form(parent: T.Object3D, color: number, rows: Section[]) {
    const coords: number[] = [], indices: number[] = [];
    const n = 32;
    rows.forEach(([y,w,d,x=0,z=0], j) => {
      for (let i=0; i<n; i++) {
        const a = i * Math.PI * 2 / n;
        coords.push(x+w*Math.sin(a),y,z+d*Math.cos(a));
        if (j) {
          const k = j*n+i, l = j*n+(i+1)%n;
          indices.push(k-n,l-n,k,k,l-n,l);
        }
      }
    });
    const end = (rows.length-1)*n;
    // Split the cap normals so hems stay crisp without distorting the fabric.
    const cap=coords.length/3;
    coords.push(...coords.slice(0,n*3), ...coords.slice(end*3));
    for (let i=1; i<n-1; i++) indices.push(cap,cap+i+1,cap+i,cap+n,cap+n+i,cap+n+i+1);
    const geo = new T.BufferGeometry();
    geo.setAttribute("position", new T.Float32BufferAttribute(coords,3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return mesh(parent,color,geo);
  }
  type XYZ = [number,number,number];
  function stroke(parent:T.Object3D, color:number, radius:number, points:XYZ[]) {
    const path = new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
    return mesh(parent,color,new T.TubeGeometry(path,16,radius,6,false));
  }
  // Sweep a flattened, tapered section along the strand. The width axis follows the curve.
  function strand(parent:T.Object3D, color:number, width:number, depth:number, points:XYZ[]) {
    const curve = new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)));
    const coords:number[]=[], indices:number[]=[];
    const axis = new T.Vector3(0,0,1);
    for(let j=0;j<=24;j++){
      const u=j/24, mid=curve.getPoint(u), tangent=curve.getTangent(u);
      const across=tangent.clone().cross(axis).normalize();
      const normal=across.clone().cross(tangent);
      const taper=Math.pow(Math.max(.0001,Math.sin(Math.PI*Math.pow(u,points.length > 4 ? .68 : .76))),.85);
      for(let i=0;i<12;i++){
        const a=i*Math.PI/6;
        const v=mid.clone().addScaledVector(across,Math.cos(a)*width*taper)
          .addScaledVector(normal,Math.sin(a)*depth*taper);
        coords.push(v.x,v.y,v.z);
        const k=j*12+i, l=j*12+(i+1)%12;
        if(j) indices.push(k-12,k,l-12,k,l,l-12);
      }
    }
    const geo=new T.BufferGeometry();
    geo.setAttribute("position",new T.Float32BufferAttribute(coords,3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return mesh(parent,color,geo);
  }
  const bell=(v:number)=>Math.exp(-v*v);
  const skin=0xffdaca, ink=0x211f30, white=0xfffbfa;
  const [hair,dark,shade,gloss]=HAIR;
  const bow=0xa9412f;
  const body = joint(scene,0,16);
  const head = joint(body,0,11.24);
  head.scale.set(.826,.845,.825);
  form(body,skin,[[7,1.04,.96],[8.18,.762,.79,0,-.06],[9.14,.72,.77,0,-.17],[10.74,.86,.92,0,-.23]]);
  if(!sporty){
    // A fine gold chain resting at the base of the neck with a small leaf charm.
    const chain:XYZ[]=[];
    for(let k=0;k<=24;k++){
      const a=k/24*Math.PI*2;
      chain.push([.86*Math.sin(a),8.27-.15*(1+Math.cos(a)),-.08+.9*Math.cos(a)]);
    }
    stroke(body,0xd9a84e,.022,chain);
    const charm=oval(body,0xe7b85a,0,7.93,.99,.075,.12,.035);
    charm.rotation.z=.5;
  }
  const blouse=form(body,classic ? white : sporty ? 0xcee7eb : jeans ? 0xfff5de : 0x192138,[[1.4,1.98,1.35],[2.5,1.86,1.36],[3.3,2.12,1.54],[4,2,1.46],
    [5.4,2.36,1.66,0,.16],[6.35,2.42,1.52,0,.12],[7.22,2.7,1.28],[7.68,2.1,1.14],[8.03,.94,.95]]);
  const fabric=blouse.geometry.attributes.position;
  for(let i=0;i<fabric.count;i++){
    const y=fabric.getY(i);
    const a=Math.atan2(fabric.getX(i),fabric.getZ(i));
    const fold=1+.044*Math.sin(9*a+y*.62)*bell((y-3.4)/1.4);
    fabric.setXYZ(i,fabric.getX(i)*fold,y,fabric.getZ(i)*fold);
  }
  blouse.geometry.computeVertexNormals();
  if(classic) for(const y of [3.22,4.4,5.48]) oval(body,0xe8e1d9,0,y,y>5?1.82:1.51,.095,.095,.06);
  form(body,classic ? ink : pants,[[-1.45,2.67,1.55],[-.4,2.87,1.78],[.65,2.6,1.63],[2.45,2,1.43]]);
  form(body,classic ? 0x373343 : pants,[[1.92,2.25,1.54],[2.48,2.08,1.5]]);
  oval(body,0xb6a493,0,2.21,1.52,.19,.19,.08);
  if (jeans) form(body,0xfff5de,[[.8,2.75,1.8],[1.2,2.67,1.74],[2.8,2.15,1.58],[4,2.12,1.51]]);
  if(outfit==="street") {
    // Leather satchel, flap, clasp and the printed bell on the baseball tee.
    form(body,leather,[[.68,1.98,.68,0,-2.22],[1,2.37,.98,0,-2.22],[6.46,2.37,.98,0,-2.22],[6.85,2,.77,0,-2.22]]);
    form(body,0xad5235,[[3.65,.1,.15,0,-3.22],[4.44,2.21,.41,0,-2.91],[6.51,2.31,.55,0,-2.77]]);
    oval(body,0xeabe79,0,3.94,-3.4,.24,.25,.09);
    mesh(body,ink,new T.BoxGeometry(2.78,2.89,.08)).position.set(0,5.39,1.88);
    oval(body,0xe8a341,0,5.4,1.95,.96,.91,.05);
    oval(body,0xe8a341,0,6.29,1.94,.17,.17,.08);
    oval(body,ink,0,5.48,2,.63,.065,.025);
    stroke(body,ink,.063,[[0,4.45,2],[.13,4.92,2],[0,5.1,2]]);
    oval(body,ink,0,5.08,2,.18,.18,.035);
  }
  if (classic) oval(body,bow,0,6.93,1.55,.3,.29,.22);

  const limbs = [-1,1].map(s => {
    if (classic || sporty) {
      form(body,sporty ? 0xadcdd9 : 0xf3effd,[[6.54,.04,.04,s*1.12,1.68],[7.49,.87,.24,s*.95,1.23],[8.14,.47,.24,s*.75,.72]]);
      stroke(body,0xaba6bf,.024,[[s*.17,7.48,1.24],[s*1.12,6.54,1.69],[s*1.81,7.49,1.24]]);
    }
    if(classic){
      strand(body,0xd5d1e2,.088,.028,[[s*.51,2.59,1.5],[s*1.14,3.14,1.34],[s*1.56,3.71,1.12]]);
      stroke(body,0x47415c,.025,[[s*.18,2.44,1.51],[s*.2,1.33,1.61],[s*.15,.1,1.76]]);
      stroke(body,0xb0aaca,.032,[[s*2.24,7.54,.36],[s*2.12,6.87,.87],[s*2.22,6.08,.69],[s*2.23,5.26,.59]]);
    }
    if (classic) stroke(body,bow,.116,[[0,6.96,1.63],[s*.88,7.23,1.69],[s*1.06,7.07,1.67],[s*.74,6.83,1.72],[0,6.96,1.72]]);
    if(!jeans) stroke(body,0x3b394c,.034,[[s*1.3,2.01,1.21],[s*1.76,1.36,1.29],[s*2.54,.64,.63]]);
    if (classic) form(body,ink,[[1.85,.144,.11,s*1.02,1.34],[2.53,.144,.11,s*.94,1.33]]);
    if (classic) form(body,bow,[[4.55,.21,.07,s*.65,1.7],[5.7,.17,.08,s*.5,1.89],[6.96,.12,.1,s*.12,1.56]]);
    const arm = joint(body,s*2.39,6.98);
    if (outfit==="street" || apron) {
      const strap=apron ? canvasCloth : leather;
      stroke(body,strap,apron ? .135 : .21,[[s*1.49,5.9,apron?1.7:1.52],[s*1.85,7.64,.9],[s*1.76,7.8,-.6],[s*1.42,6.28,apron?-1.14:-1.9]]);
      if(!apron) stroke(body,strap,.21,[[s*1.49,5.9,1.52],[s*1.83,4,1.05],[s*2.25,2.8,.08],[s*2.19,1.33,-2.18]]);
      else stroke(body,strap,.12,[[s*1.99,2.67,.9],[s*2.19,2.67,-.5],[s*.16,2.67,-1.72],[s*.86,2.93,-1.74],[s*.28,2.62,-1.8],[s*.47,.49,-1.96]]);
    }
    if(sporty) form(arm,0xb8dbe1,[[-.95,.88,.92],[.18,.82,.86],[.71,.23,.32]]);
    form(arm,jeans ? ink : skin,[[-4.68,.435,.44],[-4.27,.47,.48],[-2.1,.63,.66],[-.65,.74,.76],[.05,.72,.71],[.45,.5,.51],[.63,.13,.19]]);
    const elbow = joint(arm,0,-4.42);
    form(elbow,jeans ? ink : skin,[[-4.36,.31,.33],[-3.79,.34,.37],[-1.42,.57,.56],[-.42,.54,.55],[.25,.41,.42]]);
    const hand = joint(elbow,0,-4.14);
    oval(hand,skin,0,-.47,0,.296,.69,.49);
    oval(hand,skin,-s*.19,-.62,.42,.164,.48,.176).rotation.x=-.44;
    for(let i=0;i<4;i++){
      const length=[.72,.92,.99,.87][i];
      const z=(i-1.5)*.222;
      stroke(hand,skin,.111,[[0,-.77,z],[-s*.054,-1.16,z*1.04],[-s*.18,-.83-length,z*1.11]]);
    }
    const leg = joint(body,s*1.34,0);
    if(!jeans) form(leg,skin,[[-7.95,.73,.74],[-6.7,.81,.87],[-3,1.14,1.23],[-.45,1.22,1.4]]);
    form(leg,classic ? ink : pants,[[-2.55,1.33,1.5],[-.7,1.46,1.69],[.14,1.4,1.64]]);
    if(jeans) form(leg,pants,[[-8.18,.91,.95],[-7.56,.93,1.03],[-6.9,.91,.98],[-3,1.26,1.39],[-2.12,1.32,1.47]]);
    if(classic) form(leg,0x302e40,[[-8.11,.759,.79],[-7.51,.786,.812],[-6.74,.89,.93],[-4.45,1.1,1.18]]);
    if(classic) form(leg,ink,[[-4.97,1.075,1.16],[-4.39,1.114,1.19]]);
    const knee = joint(leg,0,-7.78);
    if(jeans) form(knee,pants,[[-6.74,.91,.87],[-6.29,.83,.9],[-5.66,.78,.81],[-2.17,.99,1.03],[-.59,.92,.96],[.22,.91,.95]]);
    else form(knee,classic ? 0x302e40 : skin,[[-7.28,.5,.54],[-5.84,.51,.6],[-2.56,.82,.94,0,-.13],[-.8,.72,.78],[.25,.77,.78]]);
    const foot=joint(knee,0,-7.13);
    const shoe=classic ? 0x39272a : jeans ? 0x252338 : sporty ? 0x477bc1 : 0xd49d58;
    if(!classic){
      if(!jeans) form(knee,sporty ? white : ink,[[-7.2,.57,.59],[-5.14,.59,.66]]);
      form(foot,shoe,[[-.51,.71,.88],[.88,.71,.74]]);
      oval(foot,white,s*.69,.31,0,.053,.29,.29);
      oval(foot,white,0,-.49,1.76,.68,.36,.55);
      for(let i=0;i<3;i++) stroke(foot,white,.062,[[-.4,.58-i*.32,.63+i*.29],[0,.63-i*.32,.79+i*.29],[.4,.58-i*.32,.63+i*.29]]);
    }
    form(foot,shoe,[[-.74,.764,1.59,0,.63],[-.43,.76,1.56,0,.65],[-.21,.73,1.42,0,.58],[.06,.69,.92,0,.16],[.34,.594,.65]]);
    form(foot,classic ? 0x201927 : white,[[-1.08,.69,1.51,0,.66],[-.85,.793,1.63,0,.65],[-.72,.783,1.62,0,.65]]);
    if(classic) stroke(foot,0x291c24,.109,[[-.61,-.27,.86],[0,.04,1.03],[.61,-.27,.86]]);
    return {s,arm,elbow,hand,leg,knee,foot};
  });

  // Sculpt the front of the skull and bake soft colour into cheeks and eye sockets.
  const face = new T.SphereGeometry(1,128,96);
  const vertices = face.attributes.position;
  const tint:number[]=[];
  // Blend cheek into jaw without a corner below the eyes.
  const widthAt=(y:number)=>2.18-.37*Math.log1p(Math.exp(-4*(y+.83)))/4;
  function features(x:number,y:number){
    const bridge=bell(x/.205)*(.275*bell((y+1.13)/.27)+.16*bell((y+.73)/.6));
    const cheek=bell((Math.abs(x)-1.18)/.62)*bell((y+.977)/.335);
    const socket=bell((Math.abs(x)-.94)/.68)*bell((y+.49)/.42);
    const chin=.61*bell((y+2.61)/.84);
    return {cheek, socket, chin, relief:bridge+.071*cheek-.093*socket+.095*bell((y+1.63)/.28)*bell(x/.7)};
  }
  function facePoint(x:number,y:number):XYZ {
    const {chin,relief}=features(x,y);
    const front=Math.sqrt(Math.max(0,1-(x/widthAt(y))**2-(y/2.72)**2));
    return [x,y,front*2.27+.15+chin+relief+.012];
  }
  for(let i=0;i<vertices.count;i++){
    const y=vertices.getY(i)*2.72;
    const x=vertices.getX(i)*widthAt(y);
    const front=vertices.getZ(i);
    const {cheek,socket,chin,relief}=features(x,y);
    const z=front*2.27+.15+chin+(front>0?relief:0);
    vertices.setXYZ(i,x,y,z);
    const c=new T.Color(0xffe0d1).lerp(new T.Color(0xff8891),cheek*.52)
      .lerp(new T.Color(0xb36766),.16*socket);
    tint.push(c.r,c.g,c.b);
  }
  face.setAttribute("color",new T.Float32BufferAttribute(tint,3));
  face.computeVertexNormals();
  mesh(head,0xffffff,face).material.vertexColors=true;

  const eyes = [-1,1].map(s=>{
    oval(head,skin,s*2.11,-.68,.08,.34,.62,.35);
    oval(head,0xe0a498,s*2.36,-.68,.18,.11,.38,.19);
    stroke(head,0xb87977,.026,[[s*2.435,-.78,.05],[s*2.45,-.46,.11],[s*2.43,-.43,.25],[s*2.421,-.65,.32]]);
    const eye = joint(head,s*.935,-.43,2.085);
    eye.rotation.y=s*.46;
    eye.scale.x=1;
    // Almond-shaped cornea with painted irises, a limbal ring and upper lid shadow.
    const cornea = new T.PlaneGeometry(1,1,60,28);
    const pts=cornea.attributes.position, irisColors:number[]=[];
    for(let j=0;j<=28;j++) for(let i=0;i<=60;i++){
      const u=i/30-1, v=1-j/14;
      const x=u*.666, y=v*Math.pow(Math.max(0,1-u*u),.71)*.278+.024*s*u;
      const r=Math.hypot(x+s*.038,y-.027)*.86;
      const z=.163-.113*u*u-.021*v*v+.035*v;
      pts.setXYZ(j*61+i,x,y,z);
      const c=new T.Color(0xfffaf8);
      if(r<.262){
        // Honey-amber iris: deep copper under the lid, warm gold glow below,
        // a bright inner ring around the pupil and radial fibres.
        const fibers=Math.sin(Math.atan2(y,x)*27)*.05;
        c.set(0x6b2a10).lerp(new T.Color(0xf6b04a),T.MathUtils.clamp(.42-y*2.6+fibers,0,1));
        const ring=bell((r-.128)/.028);
        c.lerp(new T.Color(0xffd98a),.45*ring);
        if(r>.232) c.lerp(new T.Color(0x3a170b),.86);
        if(r<.074) c.set(0x24100a);
      }
      c.multiplyScalar(1-.34*Math.pow(Math.max(v,0),3));
      irisColors.push(c.r,c.g,c.b);
    }
    cornea.setAttribute("color",new T.Float32BufferAttribute(irisColors,3));
    cornea.computeVertexNormals();
    mesh(eye,white,cornea);
    // Catch-lights: a soft main glint, a small bounce and a four-point sparkle.
    oval(eye,0xffffff,-.085*s,.1,.185,.064,.07,.015);
    oval(eye,0xfff6e8,.11*s,-.12,.18,.03,.028,.01);
    oval(eye,0xffffff,.06*s,.12,.186,.008,.038,.008);
    oval(eye,0xffffff,.06*s,.12,.186,.034,.008,.008);
    // Upper lash line with a lifted outer wing, crease and a light lower lash.
    strand(eye,0x241517,.072,.046,[[-.68*s,-.03,.07],[-.4*s,.17,.157],[.02*s,.244,.193],[.46*s,.19,.14],[.74*s,.13,.05]]);
    strand(eye,0x241517,.034,.026,[[.6*s,.16,.1],[.78*s,.2,.06],[.92*s,.3,.02]]);
    stroke(eye,0xc98a80,.009,[[-.5*s,.27,.13],[-.1*s,.36,.17],[.36*s,.34,.15],[.62*s,.24,.08]]);
    stroke(eye,0x7a4a45,.012,[[-.5*s,-.16,.1],[-.2*s,-.25,.135],[.1*s,-.255,.138],[.42*s,-.17,.105],[.6*s,-.04,.07]]);
    // Soft, gently arched brows in warm brown.
    strand(head,0x5c3833,.044,.03,[facePoint(.38*s,.2),facePoint(.78*s,.3),facePoint(1.2*s,.31),facePoint(1.56*s,.18)]);
    // Round blush and a scatter of freckles across the cheeks and nose.
    const blush=oval(head,0xff9a9a,0,0,0,.44,.2,.05);
    blush.position.set(...facePoint(s*1.22,-1.02));
    blush.position.z-=.03;
    blush.rotation.y=s*.42;
    for(const [fx,fy] of [[.46,-.92],[.62,-1.06],[.78,-.95],[.95,-1.1],[.33,-1.05]]){
      const dot=oval(head,0xc97a5e,0,0,0,.028,.024,.012);
      dot.position.set(...facePoint(s*fx,fy));
    }
    stroke(head,0xb07468,.015,[facePoint(s*.04,-1.26),facePoint(s*.1,-1.23),facePoint(s*.15,-1.25)]);
    return eye;
  });
  const mouth=joint(head,0,-1.68,0);
  const lip=(x:number,y:number):XYZ=>[x,y,facePoint(x,y-1.68)[2]];
  // A small, relaxed smile with lifted corners and a hint of lower lip.
  strand(mouth,0x6e3a40,.024,.024,[lip(-.46,.11),lip(-.24,.02),lip(0,-.015),lip(.24,.02),lip(.46,.11)]);
  stroke(mouth,0x8a4a4e,.013,[lip(-.52,.15),lip(-.47,.11),lip(-.43,.08)]);
  stroke(mouth,0x8a4a4e,.013,[lip(.43,.08),lip(.47,.11),lip(.52,.15)]);
  const lower=oval(mouth,0xf0a7a2,0,0,0,.17,.045,.02);
  lower.position.set(...lip(0,-.13));

  // One continuous crown. Sweep from the part to a high forehead, past
  // the temples and down to the nape, turning the edge under the skull.
  const crown=new T.SphereGeometry(1,96,48);
  const scalp=crown.attributes.position;
  for(let j=0;j<=48;j++) for(let i=0;i<=96;i++){
    const a=i*Math.PI/48, front=Math.cos(a),side=Math.sin(a);
    const limit=1.19+.46*(1-front)+.58*(1-T.MathUtils.smoothstep(front,-.44,.65));
    const t=j/48;
    // Close the underside inside the skull so the last triangles never
    // leave a serrated rim along the nape.
    const polar=Math.min(t/.94,1)*limit;
    const edge=T.MathUtils.smoothstep(t,.88,1);
    const r=Math.sin(polar)*(1-edge);
    const y=.38+2.97*Math.cos(polar);
    scalp.setXYZ(j*97+i,2.55*side*r-.08*Math.cos(polar),
      y+.46*edge,-.29+2.83*front*r);
  }
  crown.computeVertexNormals();
  mesh(head,hair,crown);
  // Half-up high ponytail, tied with a mustard scrunchie.
  const bun=joint(head,0,2.4,-2.95);
  const tie=mesh(bun,0xe0a245,new T.TorusGeometry(.4,.19,8,20));
  tie.rotation.x=-.9;
  oval(bun,dark,0,0,-.05,.4,.38,.36);
  strand(bun,hair,.56,.42,[[0,.05,-.15],[0,.32,-.72],[0,-.45,-1.28],[.05,-1.9,-1.42],[.14,-3.25,-1.12],[.34,-4.25,-.72]]);
  strand(bun,shade,.34,.3,[[-.1,0,-.2],[-.2,.15,-.8],[-.32,-.85,-1.25],[-.4,-2.3,-1.2],[-.25,-3.5,-.9]]);
  strand(bun,gloss,.09,.05,[[.08,.18,-.5],[.06,-.4,-1.55],[.1,-1.9,-1.72],[.24,-3.2,-1.4]]);
  strand(bun,hair,.3,.24,[[.12,0,-.2],[.3,.1,-.75],[.48,-1,-1.15],[.62,-2.4,-1.05],[.78,-3.3,-.72]]);
  for(const s of [-1,1]) strand(head,shade,.3,.16,[[s*1.95,1.3,-1.3],[s*1.35,1.95,-2.15],[s*.4,2.4,-2.95]]);
  // Bob that flips outward just below the jaw.
  for(const s of [-1,1]){
    strand(head,hair,.3,.2,[[s*1.85,-1.6,1.35],[s*2.1,-2.45,1.25],[s*2.45,-2.75,1.05],[s*2.62,-2.55,.9]]);
    strand(head,shade,.26,.18,[[s*2.2,-1.3,-.6],[s*2.35,-2.3,-.9],[s*2.7,-2.6,-1.05],[s*2.85,-2.35,-1.1]]);
  }
  strand(head,hair,.72,.44,[[-.49,2.98,.49],[-.15,2.36,1.51],[.99,1.52,1.94],[1.79,.4,1.44],[1.92,-1.29,1.48]]);
  strand(head,hair,.61,.39,[[-.25,2.93,.41],[-.79,2.11,1.69],[-1.39,1.11,1.84],[-1.84,.2,1.63],[-1.97,-1.29,1.52]]);
  const fringe=joint(head,-.44,2.63,1.51);
  // Curtain bangs parted just off centre, framing the face and clearing the eyes.
  const F=(x:number,y:number,z:number):XYZ=>[x+.44,y-2.63,z-1.51];
  for(const s of [-1,1]){
    strand(fringe,hair,.42,.28,[F(.2,3,.9),F(s*.7+.2,2.4,2.05),F(s*1.3+.1,1.3,2.4),F(s*1.75,.2,2.02),F(s*1.95,-.7,1.58)]);
    strand(fringe,shade,.26,.2,[F(.15,2.9,.95),F(s*.55+.15,2.2,2.2),F(s*1.05,1.1,2.55),F(s*1.4,.25,2.35),F(s*1.55,-.35,2.05)]);
    strand(fringe,gloss,.05,.03,[F(s*.55+.2,2.5,2.2),F(s*1.2+.1,1.4,2.62),F(s*1.65,.3,2.3)]);
    strand(fringe,hair,.22,.14,[F(.1,2.95,.9),F(s*.22,2.2,2.3),F(s*.45,1.1,2.62),F(s*.56,.58,2.62)]);
  }
  for (const s of [-1,1]){
    strand(head,hair,.39,.43,[[s*1.09,2.71,1.11],[s*1.77,1.38,1.49],[s*1.9,-.45,1.45],[s*1.75,-2.37,1.52]]);
    strand(head,dark,.15,.16,[[s*1.88,1.79,.48],[s*2.36,.2,.62],[s*2.14,-1.54,.71],[s*2.35,-1.98,.94]]);
    strand(head,hair,.31,.27,[[s*1.29,1.99,1.24],[s*1.67,1.09,1.63],[s*1.84,.12,1.56],[s*1.94,-.94,1.46],[s*1.62,-2.26,1.69]]);
    strand(head,shade,.18,.14,[[s*1.98,.8,-1.46],[s*1.97,-.32,-1.83],[s*1.5,-1.13,-2.05],[s*.57,-1.69,-2.45]]);
    for(let k=0;k<5;k++){
      const a=k*.24;
      strand(head,k%2?hair:gloss,.19,.115,[[-.12,3.14,-.31],[s*(1.18+a*.59),2.12,-1.91+a],[s*(1.53+a*.68),.48,-2.47+a],[s*.72,-1.58,-2.53]]);
    }
  }
  return {scene,body,head,bun,fringe,eyes,mouth,limbs};
}

function rig(outfit:string){
  const {scene,body,head,bun,fringe,eyes,mouth,limbs}=sculpt(outfit);
  const unit=.054;
  const model=new T.Scene();
  const bones:T.Bone[]=[];
  const map=new Map<T.Group,T.Bone>();
  function bone(name:string,group:T.Group,parent?:T.Bone){
    const b=new T.Bone();
    b.name=name;
    b.position.copy(group.position).multiplyScalar(unit);
    b.quaternion.copy(group.quaternion);
    b.scale.copy(group.scale);
    (parent??model).add(b);
    bones.push(b);
    map.set(group,b);
    return b;
  }
  const hips=bone("Hips",body);
  if(outfit==="cafe" || outfit==="shift"){
    const fabric=new T.PlaneGeometry(1,1,20,32);
    for(let j=0;j<=32;j++)for(let i=0;i<=20;i++){
      const y=6.69-j*.55,u=i/10-1;
      const w=y>2.6?1.54+(6.69-y)*.15:Math.min(3.12,2.15+(2.6-y)*.31);
      const z=(y>2.6?2.02:2.18)-.5*u*u-.65*u**6+(.04+.008*Math.max(0,-y))*Math.sin(12*u+.11*y);
      fabric.attributes.position.setXYZ(j*21+i,unit*Math.sin(u*1.32)*w,unit*y,unit*z);
    }
    fabric.computeVertexNormals();
    const apron=new T.Mesh(fabric,new T.MeshStandardMaterial({color:0xe3c6ac,side:T.DoubleSide}));
    apron.name="Apron";
    hips.add(apron);
  }
  const chest=bone("Chest",new T.Group(),hips);
  chest.position.y=unit*3.1;
  const skull=bone("Head",head,chest);
  skull.position.y-=chest.position.y;
  bone("Bun",bun,skull);
  bone("Fringe",fringe,skull);
  bone("Mouth",mouth,skull);
  eyes.forEach((e,i)=>bone(i?"EyeL":"EyeR",e,skull));
  for(const {s,arm,elbow,hand,leg,knee,foot} of limbs){
    const side=s>0?"L":"R";
    const shoulder=bone("UpperArm"+side,arm,chest);
    shoulder.position.y-=chest.position.y;
    bone("Hand"+side,hand,bone("Forearm"+side,elbow,shoulder));
    bone("Foot"+side,foot,bone("Shin"+side,knee,bone("Thigh"+side,leg,hips)));
  }
  scene.updateMatrixWorld(true);
  model.updateMatrixWorld(true);
  const skeleton=new T.Skeleton(bones);
  const pos:number[]=[],norm:number[]=[],col:number[]=[],idx:number[]=[],joints:number[]=[],weights:number[]=[];
  const p=new T.Vector3(),n=new T.Vector3(),matrix=new T.Matrix3();
  const smooth=T.MathUtils.smoothstep;
  scene.traverse(obj=>{
    if(!(obj instanceof T.Mesh))return;
    const src=map.get(obj.parent as T.Group)!;
    const {position,normal,color}=obj.geometry.attributes;
    const base=pos.length/3;
    matrix.getNormalMatrix(obj.matrixWorld);
    for(let i=0;i<position.count;i++){
      p.fromBufferAttribute(position,i).applyMatrix4(obj.matrixWorld);
      n.fromBufferAttribute(normal,i).applyNormalMatrix(matrix);
      pos.push(p.x*unit,p.y*unit,p.z*unit);
      if(n.lengthSq()<.001) n.set(0,1,0);
      norm.push(n.x,n.y,n.z);
      const c=color?new T.Color(color.getX(i),color.getY(i),color.getZ(i)):obj.material.color.clone();
      // Subtle contact shading at the neckline and hems.
      if(src===hips) c.multiplyScalar(1-.19*smooth(p.y,22,24.7));
      if(src===skull && HAIR.includes(obj.material.color.getHex())) c.multiplyScalar(.8+.3*smooth(p.y,26.5,30));
      col.push(c.r,c.g,c.b);
      let a=src,b=src,w=0;
      if(src===hips){b=chest;w=smooth(p.y,17.6,21);}
      for(const [upper,lower,y,span] of [["UpperArm","Forearm",18.49,1.33],["Thigh","Shin",8.22,1.42],["Forearm","Hand",14.35,.54]] as const){
        if((src.name.startsWith(upper)||src.name.startsWith(lower)) && Math.abs(p.y-y)<span){
          const side=src.name.slice(-1);
          a=bones.find(j=>j.name===upper+side)!;
          b=bones.find(j=>j.name===lower+side)!;
          w=1-smooth(p.y,y-span,y+span);
        }
      }
      joints.push(bones.indexOf(a),w?bones.indexOf(b):0,0,0);
      weights.push(1-w,w,0,0);
    }
    const index=obj.geometry.index;
    for(let i=0;i<(index?.count??position.count);i++)idx.push(base+(index?index.getX(i):i));
  });
  const geom=new T.BufferGeometry();
  geom.setIndex(idx);
  geom.setAttribute("position",new T.Float32BufferAttribute(pos,3));
  geom.setAttribute("normal",new T.Float32BufferAttribute(norm,3));
  geom.setAttribute("color",new T.Float32BufferAttribute(col,3));
  geom.setAttribute("skinIndex",new T.Uint16BufferAttribute(joints,4));
  geom.setAttribute("skinWeight",new T.Float32BufferAttribute(weights,4));
  const mesh=new T.SkinnedMesh(geom,new T.MeshStandardMaterial({vertexColors:true,roughness:.8}));
  mesh.name="Reze_"+outfit;
  model.add(mesh);
  mesh.bind(skeleton);
  return model;
}

// A portable idle clip for DCC previews. The website drives the same rig from its ledge solver.
function idle(){
  const times=Array.from({length:33},(_,i)=>i/8);
  const tracks:T.KeyframeTrack[]=[];
  for(const side of ["L","R"]){
    const s=side==="L"?1:-1;
    tracks.push(new T.QuaternionKeyframeTrack("UpperArm"+side+".quaternion",times,
      times.flatMap(t=>new T.Quaternion().setFromEuler(new T.Euler(-.04,0,s*(.16+.019*Math.sin(t*Math.PI)))).toArray())));
    tracks.push(new T.VectorKeyframeTrack("Eye"+side+".scale",[0,2,2.09,2.19,4],
      [1,1,1,1,1,1,1,.08,1,1,1,1,1,1,1]));
  }
  tracks.push(new T.QuaternionKeyframeTrack("Chest.quaternion",times,
    times.flatMap(t=>new T.Quaternion().setFromEuler(new T.Euler(.014*Math.sin(t*Math.PI),0,0)).toArray())));
  tracks.push(new T.QuaternionKeyframeTrack("Head.quaternion",times,
    times.flatMap(t=>new T.Quaternion().setFromEuler(new T.Euler(0,.18*Math.sin(t*Math.PI/2),.042*Math.sin(t*Math.PI))).toArray())));
  return new T.AnimationClip("Idle",4,tracks);
}

const source=JSON.parse(readFileSync(new URL("./reze-motion.json",import.meta.url),"utf8"));
const mocap=Object.keys(source).map(name=>{
  const {tracks,rate,height}=source[name];
  const channels:T.KeyframeTrack[]=Object.keys(tracks).map(bone=>{
    const values=tracks[bone];
    const times=Array.from({length:values.length/4},(_,i)=>i/rate);
    return new T.QuaternionKeyframeTrack(bone+".quaternion",times,values);
  });
  if(height) channels.push(new T.VectorKeyframeTrack("Hips.position",
    height.map((_:number,i:number)=>i/rate),height.flatMap((y:number)=>[0,16*.054+y,0])));
  return new T.AnimationClip(name,-1,channels);
});
const folder=process.env.REZE_MODEL_DIR || "web/public/models";
mkdirSync(folder,{recursive:true});
for(const outfit of ["classic","street","sport","cafe","shift"]){
  const scene=rig(outfit);
  const raw=await new GLTFExporter().parseAsync(scene,{binary:true,trs:true,animations:[idle(),...mocap]});
  const dest=folder+"/reze-"+outfit+".glb";
  writeFileSync(dest,new Uint8Array(raw as ArrayBuffer));
  if(process.env.GLTFPACK){
    execFileSync(process.execPath,[process.env.GLTFPACK,"-i",dest,"-o",dest,"-cc","-kn","-noq","-ce","ext"]);
  }
}
