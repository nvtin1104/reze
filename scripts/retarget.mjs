// Carnegie Mellon Graphics Lab Motion Capture Database, http://mocap.cs.cmu.edu/
// Run node scripts/retarget.mjs [folder containing CMU .asf and .amc files].
import {Euler,Quaternion,Vector3} from 'three';
import {readFileSync,writeFileSync} from 'node:fs';
const clips={};
const rad=Math.PI/180;
const rot=(x=0,y=0,z=0)=>new Quaternion().setFromEuler(new Euler(x*rad,y*rad,z*rad,'ZYX'));
async function source(id,filename){
  if(process.argv[2]) return readFileSync(process.argv[2]+'/'+filename,'utf8');
  const res=await fetch('https://mocap.cs.cmu.edu/subjects/'+id+'/'+filename);
  if(!res.ok) throw Error(filename+' '+res.status);
  return res.text();
}
for(const [name,trial,start,end] of [['Walk','07_01',63,195],['Wave','141_16',0,228],['Jump','83_42',228,456]]){
  const id=trial.split('_')[0];
  const asf=await source(id,id+'.asf');
  const frames=[];
  for(const line of (await source(id,trial+'.amc')).split(/\r?\n/)){
    const [key,...v]=line.trim().split(/\s+/);
    if(+key) frames.push({});
    else if(frames.length) frames.at(-1)[key]=v.map(Number);
  }
  const axes={};
  for(const part of asf.split(/\bbegin\b/).slice(1)){
    const key=part.match(/name\s+(\w+)/)?.[1];
    if(!key) continue;
    const xyz=part.match(/axis\s+([^\r\n]+)/)[1].split(/\s+/).slice(0,3).map(Number);
    const channels=part.match(/dof\s+([^\r\n]+)/)?.[1].trim().split(/\s+/)??[];
    axes[key]={axis:rot(...xyz),channels};
  }
  function pose(f){
    function local(key){
      const {axis,channels}=axes[key];
      const vals=['rx','ry','rz'].map(k=>f[key][channels.indexOf(k)]??0);
      return axis.clone().multiply(rot(...vals)).multiply(axis.clone().invert());
    }
    const out={};
    const torso=local('lowerback').multiply(local('upperback')).multiply(local('thorax'));
    const root=rot(...f.root.slice(3));
    const forward=new Vector3(0,0,1).applyQuaternion(root);
    root.premultiply(rot(0,-Math.atan2(forward.x,forward.z)/rad));
    out.Chest=root.clone().multiply(torso);
    for(const s of [-1,1]){
      const side=s>0?'L':'R',p=side.toLowerCase();
      const armRest=rot(0,0,s*90);
      const legRest=rot(0,0,s*20);
      out['Thigh'+side]=root.clone().multiply(local(p+'femur')).multiply(legRest);
      out['Shin'+side]=rot(f[p+'tibia'][0]);
      out['Foot'+side]=rot(f[p+'foot'][0]);
      out['UpperArm'+side]=local(p+'clavicle').multiply(local(p+'humerus')).multiply(armRest);
      out['Forearm'+side]=armRest.clone().invert().multiply(local(p+'radius')).multiply(armRest);
      out['Hand'+side]=armRest.clone().invert().multiply(local(p+'wrist')).multiply(local(p+'hand')).multiply(armRest);
    }
    return out;
  }

  // Resample 120 Hz captures to 40 Hz. Keep horizontal travel in the UI's ledge solver.
  const keys=[];
  for(let i=start;i<=end;i+=3) keys.push(pose(frames[i]));
  const tracks={};
  for(const bone in keys[0]){
    if(name==='Wave' && /Thigh|Foot|Shin/.test(bone)) continue;
    const quats=keys.map(k=>k[bone]);
    if(name==='Walk'){
      const first=quats[0].clone().slerp(quats.at(-1),.5);
      for(let j=0;j<4;j++){
        quats[j].slerp(first,1-j/4);
        quats.at(-1-j).slerp(first,1-j/4);
      }
    }
    tracks[bone]=quats.flatMap((q,i)=>{
      if(i && q.dot(quats[i-1])<0) q.set(-q.x,-q.y,-q.z,-q.w);
      return q.toArray().map(x=>+x.toFixed(5));
    });
  }
  clips[name]={trial,rate:40,tracks};
  if(name==='Jump'){
    // Retain vertical displacement in metres for standalone playback.
    const y0=frames[start].root[1];
    clips[name].height=keys.map((_,i)=>+((frames[start+3*i].root[1]-y0)*.0254/.45).toFixed(5));
  }
}
writeFileSync(new URL('./reze-motion.json',import.meta.url),JSON.stringify(clips)+'\n');
