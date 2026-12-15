const Effects=(()=>{
 let audio
 function unlock(){
  if(!window.AudioContext)return
  try{audio??=new AudioContext();if(audio.state==='suspended')audio.resume().catch(()=>{})}catch{}
 }
 function sound(kind){
  if(!audio)return
  const notes={move:[300],capture:[190,135],check:[420,620],end:[392,494,587]}
  notes[kind].forEach((hz,i)=>{
   const osc=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime+i*.075
   const duration=kind==='end'?.22:.09
   osc.type='sine';osc.frequency.setValueAtTime(hz,t)
   if(kind==='move'||kind==='capture')osc.frequency.exponentialRampToValueAtTime(hz*.35,t+duration)
   gain.gain.setValueAtTime(.001,t);gain.gain.exponentialRampToValueAtTime(.11,t+.005)
   gain.gain.exponentialRampToValueAtTime(.001,t+duration)
   osc.connect(gain).connect(audio.destination);osc.start(t);osc.stop(t+duration)
  })
 }
 function animate(move,ms,dragged){
  if(!ms||matchMedia('(prefers-reduced-motion: reduce)').matches)return
  const sq=s=>document.querySelector('[data-s="'+s+'"]')
  function slide(a,b){
   const from=sq(a),to=sq(b),svg=to?.querySelector('svg')
   if(!from||!svg)return
   const x=from.offsetLeft-to.offsetLeft,y=from.offsetTop-to.offsetTop
   svg.style.zIndex=3
   const anim=svg.animate([{transform:'translate('+x+'px,'+y+'px)'},{transform:'none'}],{duration:ms,easing:'cubic-bezier(.2,.7,.3,1)'})
   anim.onfinish=()=>svg.style.removeProperty('z-index')
  }
  if(move.captured){
   const target=move.flags.includes('e')?move.to[0]+move.from[1]:move.to
   const cell=sq(target)
   cell.insertAdjacentHTML('beforeend',piece(move.captured,move.color==='w'?'b':'w'))
   const taken=cell.lastElementChild
   taken.style.zIndex='1'
   taken.animate([{opacity:.85},{opacity:0}],{duration:ms,fill:'forwards'}).onfinish=()=>taken.remove()
  }
  if(!dragged)slide(move.from,move.to)
  if(move.flags.includes('k'))slide('h'+move.to[1],'f'+move.to[1])
  if(move.flags.includes('q'))slide('a'+move.to[1],'d'+move.to[1])
 }
 return {unlock,sound,animate}
})()
