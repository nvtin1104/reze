import * as T from "three";
import { styleAvatar } from "./rezeShader";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";
import { clone } from "three/addons/utils/SkeletonUtils.js";

export type Model = "anime" | "natural";
export type Outfit = "classic" | "street" | "sport" | "cafe" | "shift";

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const assets = new Map<Outfit, Promise<T.Group>>();
const unit = .054;

export function loadPet(outfit: Outfit) {
  let pending = assets.get(outfit);
  if (!pending) {
    pending = loader.loadAsync(`/models/reze-${outfit}.glb`).then(({scene,animations})=>{
      if (!scene.getObjectByName("Head")) throw new Error("Missing Reze skeleton");
      scene.animations=animations;
      return scene;
    }).catch(error=>{assets.delete(outfit);throw error;});
    assets.set(outfit,pending);
  }
  return pending;
}

export function createPet(canvas: HTMLCanvasElement, model:Model, asset:T.Group, shared?: T.WebGLRenderer) {
  const natural = model === "natural";
  const avatar = clone(asset);
  const releaseStyle=styleAvatar(avatar);
  const joint = (name:string) => {
    const node=avatar.getObjectByName(name);
    if(!node) throw new Error("Missing joint: "+name);
    return node;
  };
  const body=joint("Hips"), chest=joint("Chest"), head=joint("Head");
  const fringe=joint("Fringe"), bun=joint("Bun"), mouth=joint("Mouth");
  const eyes=[joint("EyeR"),joint("EyeL")];
  // Keep a curved lash visible when the eye bone flattens during a blink.
  const lashMaterial=new T.MeshBasicMaterial({color:0x332132});
  const lashes=eyes.map((eye,i)=>{
    const side=i===0?-1:1;
    const path=new T.CatmullRomCurve3([-.68,-.35,0,.34,.71].map(x=>
      new T.Vector3(side*x*unit,(.14*x*x-.046)*unit,(.226-.22*x*x)*unit)));
    const lash=new T.Mesh(new T.TubeGeometry(path,20,.034*unit,6),lashMaterial);
    lash.position.copy(eye.position);
    lash.quaternion.copy(eye.quaternion);
    head.add(lash);
    return lash;
  });
  // Sample imported quaternion tracks at the ledge solver's clock, independently
  // for every instance (wardrobe, thumbnails and live pet).
  const motion = new Map(asset.animations.filter(clip=>clip.name!=="Idle").map(clip=>[
    clip.name, clip.tracks.filter(track=>track.name.endsWith(".quaternion")).map(track=>({
      bone:joint(track.name.split(".")[0]),
      sample:new T.QuaternionLinearInterpolant(track.times,track.values,4),
      duration:clip.duration
    }))
  ]));
  const trajectory=asset.animations.find(c=>c.name==="Jump")?.tracks.find(track=>track.name==="Hips.position");
  const jumpHeight=trajectory && new T.LinearInterpolant(trajectory.times,trajectory.values,3);
  const targetRotation=new T.Quaternion();
  function animate(name:string,u:number,weight:number){
    if(weight<=0) return;
    for(const {bone,sample,duration} of motion.get(name)??[]){
      targetRotation.fromArray(sample.evaluate(duration*u)).normalize();
      bone.quaternion.slerp(targetRotation,weight*(bone.name.startsWith("Hand") ? .5 : 1));
    }
  }
  const limbs=[-1,1].map(s=>{
    const side=s>0?"L":"R";
    return {s,arm:joint("UpperArm"+side),elbow:joint("Forearm"+side),hand:joint("Hand"+side),
      leg:joint("Thigh"+side),knee:joint("Shin"+side),foot:joint("Foot"+side)};
  });
  if(!natural){
    head.scale.multiplyScalar(1.23);
    head.position.y+=.47*unit;
  }
  const cloth=avatar.getObjectByName("Apron") as T.Mesh | undefined;
  const base=cloth?.geometry.attributes.position;
  if(cloth) cloth.geometry=cloth.geometry.clone();

  // Mesh compression may reorder vertices. Recover the drape from rest coordinates.
  function drape(){
    if(!cloth || !base) return;
    const pos=cloth.geometry.attributes.position;
    const [left,right]=limbs;
    function forward(l:typeof left,length:number){
      const thigh=l.leg.rotation.x, shin=thigh+l.knee.rotation.x;
      const kneeY=7.78*Math.cos(thigh);
      return -Math.min(length,kneeY)*Math.tan(thigh)-Math.max(0,length-kneeY)*Math.tan(shin);
    }
    const bend=Math.max(0,-left.leg.rotation.x,-right.leg.rotation.x);
    for(let i=0;i<pos.count;i++){
      const x=base.getX(i)/unit,y=base.getY(i)/unit,length=Math.max(0,-y);
      const a=forward(left,length),b=forward(right,length);
      const mix=T.MathUtils.clamp(.5+x/3,0,1);
      const clearance=1.24*bend*Math.exp(-length*.23)*T.MathUtils.clamp(1-y/2.6,0,1);
      const leading=Math.max(0,a,b)+clearance;
      const lift=leading*.84+Math.max(0,a*(1-mix)+b*mix)*.16;
      pos.setXYZ(i,x*unit,(y+.011*length*leading)*unit,base.getZ(i)+lift*unit);
    }
    pos.needsUpdate=true;
    cloth.geometry.computeVertexNormals();
  }
  const renderer = shared ?? new T.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setSize(352, 352, false);
  const scene = new T.Scene();
  const camera = new T.OrthographicCamera(-20, 20, 20, -20, 1, 120);
  camera.position.set(0, 16, 72);
  const key = new T.DirectionalLight(0xffeee2, 2.09);
  key.position.set(-4, 7, 5);
  const rim = new T.DirectionalLight(0xccbbff, 2.6);
  rim.position.set(3, 4, -4);
  const fill = new T.DirectionalLight(0xfff5ea,.72);
  fill.position.set(3,1,6);
  scene.add(key, rim, fill, new T.HemisphereLight(0xfffaff, 0xe0caff, 1.58));

  const stage=new T.Group();
  stage.scale.setScalar(1/unit);
  stage.add(avatar);
  scene.add(stage);
  const sole=new T.Vector3();
  avatar.traverse(node=>{if(node instanceof T.SkinnedMesh) node.frustumCulled=false;});
  return {
    draw(t:number, walk:number, yaw:number, jump:number, rest:number, wave:number, click:number, phase=t*9, progress=t%1, airborne=jump, preview=false) {
      const stride = Math.sin(phase)*walk;
      const breath = Math.sin(t*2.8);
      const crouch = Math.sin(Math.PI*rest)**2;
      const roll = T.MathUtils.smoothstep(rest,.23,1);
      body.position.y = (16 + click*1.45 - rest*13.18)*unit;
      if(preview && jump && jumpHeight && trajectory){
        const y=jumpHeight.evaluate(progress*trajectory.times[trajectory.times.length-1])[1];
        body.position.y+=Math.max(0,y-16*unit)*airborne;
      }
      body.position.x = .14*walk*Math.cos(phase)*unit;
      chest.rotation.set(.012*breath+.34*crouch,-.106*stride,.014*breath-.066*wave+.19*crouch);
      body.rotation.set(.045*walk, yaw*(1-rest)+.052*stride-.68*crouch, roll*1.55+.025*walk*Math.cos(phase), "ZXY");
      head.rotation.set(.08*rest-.12*click-.075*walk,-yaw*(.36*walk+.31*jump+.18*wave),.16*wave+.028*breath-.09*rest);
      bun.rotation.z=.18*stride;
      for (const {s,arm,elbow,hand,leg,knee,foot} of limbs) {
        leg.rotation.set(-rest*(s===1?.58:.86)-.78*crouch,0,-.13*rest);
        knee.rotation.set(rest*.98+1.56*crouch,0,0);
        foot.rotation.set(-.62*crouch,0,0);
        hand.rotation.set(0,s*.34,s*.063);
        arm.rotation.set(-(s===1?1.85:1.2)*roll-.38*crouch,0,s*(.17+.52*click));
        elbow.rotation.set(-.17-1.42*rest,0,-s*.48*rest);
      }
      animate("Walk",phase/(2*Math.PI)%1,walk);
      animate("Wave",progress,wave);
      animate("Jump",progress,jump);
      // Align the lowest shoe with the ledge instead of guessing the hip bob.
      if (walk > 0 || rest > 0 || jump > 0) {
        let floor=Infinity;
        for(const {foot} of limbs){
          foot.updateWorldMatrix(true,false);
          for(const z of [-.76,1.99]){
            sole.set(0,-1.08*unit,z*unit).applyMatrix4(foot.matrixWorld);
            floor=Math.min(floor,sole.y);
          }
        }
        const target=click*1.45;
        const standing=1-T.MathUtils.smoothstep(rest,.68,1);
        body.position.y+=(target-floor)*unit*standing*(1-airborne);
      }
      const blink=1-T.MathUtils.smoothstep(Math.abs(t%4-3.86),0,.135);
      eyes.forEach((eye,i)=>{
        const closed=Math.max(rest,i===0?click:0,blink);
        const lid=T.MathUtils.smoothstep(closed,.68,.96);
        eye.scale.y=Math.max(.002,(natural ? .88 : 1.12)*(1-closed));
        eye.position.z=lashes[i].position.z-.43*unit*lid;
        lashes[i].visible=lid>0;
        lashes[i].scale.y=lid;
      });
      mouth.scale.y=1+.34*click+.19*wave;
      fringe.rotation.z=.022*stride+.006*breath-.034*rest;
      drape();
      renderer.render(scene,camera);
    },
    frame(portrait: boolean) {
      camera.zoom = portrait ? 3.42 : 1;
      camera.position.y = portrait ? 26.4 : 16;
      camera.updateProjectionMatrix();
    },
    dispose() {
      cloth?.geometry.dispose();
      releaseStyle();
      lashMaterial.dispose();
      lashes.forEach(lash=>lash.geometry.dispose());
      const skeletons=new Set<T.Skeleton>();
      avatar.traverse(node=>{if(node instanceof T.SkinnedMesh) skeletons.add(node.skeleton);});
      skeletons.forEach(s=>s.dispose());
      if (shared) return;
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}

// Reuse one context to render all five wardrobe thumbnails.
export async function outfitImages(ids: Outfit[]) {
  const models = await Promise.all(ids.map(loadPet));
  const renderer = new T.WebGLRenderer({ alpha:true, antialias:true });
  const images: Partial<Record<Outfit,string>> = {};
  try {
    for(const id of ids) {
      const pet = createPet(renderer.domElement,"natural",models[ids.indexOf(id)],renderer);
      try {
        pet.draw(.45,0,id === "street" ? -.62 : -.16,0,0,0,0);
        images[id] = renderer.domElement.toDataURL();
      } finally { pet.dispose(); }
    }
  } finally {
    renderer.dispose();
    renderer.forceContextLoss();
  }
  return images;
}
