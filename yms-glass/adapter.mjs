// Narrow yms adapter for a native single-surface Liquid Glass renderer.
// No DOM snapshot is permitted. Renderer receives only text, visual tokens,
// and geometry from the specific segmented control; local UI stays authoritative.
export function createYmsSegmentBridge({load, motion, transparency, contrast, forced, onError=()=>{}}){
  let pending=null, renderer=null, cancel=null, active=null;
  const safe=()=>!motion.matches&&!transparency.matches&&!contrast.matches&&!forced.matches;
  const stop=()=>{
    cancel?.();cancel=null;
    if(active)active.removeAttribute('data-yms-lens-active');
    active=null;
  };
  for(const query of [motion,transparency,contrast,forced]) query.addEventListener('change',stop);
  function warm(){
    if(!safe()||pending||renderer)return;
    pending=Promise.resolve().then(load).then(mod=>{
      if(typeof mod?.playYmsLens==='function')renderer=mod.playYmsLens;
    }).catch(()=>onError());
  }
  function eligible(group){
    const buttons=[...(group?.children||[])];
    return group?.matches('.seg')&&buttons.length>=2&&buttons.length<=6&&
      buttons.every(b=>b.matches('button')&&b.hasAttribute('aria-pressed'))&&
      buttons.filter(b=>b.getAttribute('aria-pressed')==='true').length===1;
  }
  function play(group,to){
    if(!eligible(group)||!safe())return;
    const buttons=[...group.children],from=buttons.findIndex(b=>b.getAttribute('aria-pressed')==='true');
    if(!Number.isInteger(to)||to===from||!buttons[to]||buttons[to].hidden||buttons[to].disabled)return;
    if(!renderer){warm();return;}
    const bounds=group.getBoundingClientRect();
    if(!bounds.width||!bounds.height||bounds.width>520||bounds.height>96)return;
    const parts=buttons.map(b=>{
      const rect=b.getBoundingClientRect();
      const style=getComputedStyle(b);
      return {x:rect.left-bounds.left,y:rect.top-bounds.top,width:rect.width,height:rect.height,
        label:b.textContent.trim().slice(0,40),font:style.font,color:style.color};
    });
    if(parts.some(p=>!p.width||!p.height||!p.label||p.y<-.5||p.y+p.height>bounds.height+.5)||
      parts.some((p,i)=>i>0&&p.x<parts[i-1].x+parts[i-1].width-.5))return;
    stop();
    const groupStyle=getComputedStyle(group);
    const lensStyle=getComputedStyle(group,'::before');
    const token={};active=group;
    const done=()=>{if(group.lensToken!==token)return;group.lensToken=null;active=null;cancel=null;group.removeAttribute('data-yms-lens-active');};
    group.lensToken=token;
    try{
      const dispose=renderer({group,from,to,parts,width:bounds.width,height:bounds.height,
        track:groupStyle.backgroundColor,fill:lensStyle.backgroundColor,radius:parseFloat(lensStyle.borderRadius)||bounds.height/2,done});
      if(typeof dispose==='function'&&group.lensToken===token){
        group.setAttribute('data-yms-lens-active','');
        cancel=()=>{dispose();done();};
      }else done();
    }catch{done();onError();}
  }
  return {eligible,warm,play,stop};
}
