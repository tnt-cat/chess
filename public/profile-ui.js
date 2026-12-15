/* Profile presentation and local avatar preparation. */
const ProfileView=(()=>{
 const pieces={n:'Конь',q:'Ферзь',k:'Король',r:'Ладья',b:'Слон',p:'Пешка'}
 const illustrated={'evo-alpha':'Корона','evo-recovery':'Оберег',robot:'Робот','evo-apex':'Вершина',oracle:'Оракул',phoenix:'Феникс'}
 const presets=[...Object.entries(pieces),...Object.entries(illustrated)]
 function presetAvatar(code){
  if(Object.hasOwn(pieces,code))return piece(code,'w')
  if(code==='oracle'||code==='phoenix')return ChessInsignia.title(code,0)
  return Object.hasOwn(illustrated,code)?pcIcon(code):piece('n','w')
 }
 const modes=[['rapid','Рапид'],['blitz','Блиц'],['bullet','Пуля']]
 const dayMs=86400000,dateFmt=new Intl.DateTimeFormat('ru',{day:'numeric',month:'short',timeZone:'UTC'})
 const blank=()=>({win:0,draw:0,loss:0}),total=x=>x.win+x.draw+x.loss
 const modeOf=g=>{
  if(!g.initial)return ''
  const mins=(g.initial+40*(g.inc||0))/60000
  return mins<3?'bullet':mins<10?'blitz':mins<=30?'rapid':''
 }
 const dateOf=g=>{
  const stamp=new Date(g.finishedAt)
  if(Number.isFinite(g.finishedAt)&&Number.isFinite(+stamp))return stamp.toISOString().slice(0,10)
  const parts=/^(\d{2})\.(\d{2})\.(\d{4})$/.exec(g.date||'')
  const iso=parts?parts[3]+'-'+parts[2]+'-'+parts[1]:null
  return iso&&Number.isFinite(Date.parse(iso))?iso:null
 }
 const countryCodes=['UZ','KZ','RU','UA','KG','TJ','TR','DE','FR','GB','US','JP']
 const countries=new Intl.DisplayNames(['ru'],{type:'region',fallback:'none'})
 const countryName=code=>countryCodes.includes(code)?countries.of(code):''
 const flag=code=>'<img class="player-flag" src="assets/flags/'+(countryName(code)?code:'neutral')+'.svg" alt="'+(countryName(code)||'Нейтральный флаг')+'" title="'+(countryName(code)||'Нейтральный флаг')+'">'
 function countryOptions(current){
  return '<option value="">Нейтральный флаг</option>'+countryCodes.map(code=>'<option value="'+code+'" '+(code===current?'selected':'')+'>'+countryName(code)+'</option>').join('')
 }
 function countryPicker(current){
  const selected=countryName(current)?current:''
  return ['',...countryCodes].map(code=>{
   const label=countryName(code)||'Нейтральный флаг'
   return '<label class="flag-choice" title="'+label+'"><input type="radio" name="country" aria-label="'+label+'" value="'+code+'" '+(code===selected?'checked':'')+'>'+flag(code)+'</label>'
  }).join('')
 }
 function stats(archive,selected,chosen,now=new Date()){
  const colors={w:blank(),b:blank()},days=new Map(),summary=blank()
  let best=0,streak=0
  const filtered=archive.filter(g=>g&&!g.imported&&g.mode==='bot'&&modeOf(g)===selected&&['w','b'].includes(g.human))
  for(const g of filtered.reverse()){
   const result=PlayerStats.outcome(g)
   if(!['win','draw','loss'].includes(result))continue
   summary[result]++;colors[g.human][result]++
   streak=result==='win'?streak+1:0;best=Math.max(best,streak)
   const date=dateOf(g)
   if(date){
    const counts=days.get(date)||blank()
    counts[result]++;days.set(date,counts)
   }
  }
  const last=Date.parse([...days.keys()].sort().at(-1)||now.toISOString().slice(0,10))
  const window=Array.from({length:14},(_,i)=>{
   const date=new Date(last-(13-i)*dayMs),iso=date.toISOString().slice(0,10)
   return {day:iso,label:dateFmt.format(date),...(days.get(iso)||blank())}
  })
  return {summary,colors,best,streak,window,day:window.find(x=>x.day===chosen)||window.at(-1)}
 }
 function chart(window,selected,btn){
  const max=Math.max(1,...window.map(total))
  return '<div class="profile-chart" aria-label="Активность за 14 дней">'+window.map((d,i)=>{
   const count=total(d),height=100*count/max
   return btn('profileDay-'+i,'<span class="profile-bar-track"><i style="height:'+height+'%"></i></span><span>'+d.day.slice(-2)+'</span>','profile-day',
    'aria-pressed="'+(d.day===selected)+'" aria-label="'+d.label+' · партий '+count+'" title="'+d.label+' · партий '+count+'"')
  }).join('')+'</div>'
 }
 const allowedImage=/^data:image\/(?:jpeg|webp|png);base64,[A-Za-z0-9+/=]+$/
 async function crop(file){
  if(!file||file.size>8*1024*1024)throw Error('Выберите PNG, JPEG или WebP размером до 8 МБ.')
  const bytes=new Uint8Array(await file.slice(0,12).arrayBuffer()),part=(i,n)=>String.fromCharCode(...bytes.slice(i,i+n))
  const png=part(0,8)==='\x89PNG\r\n\x1a\n'
  const jpeg=bytes[0]===255&&bytes[1]===216&&bytes[2]===255
  const webp=part(0,4)==='RIFF'&&part(8,4)==='WEBP'
  if(!png&&!jpeg&&!webp)throw Error('Поддерживаются PNG, JPEG и WebP.')
  const source=await new Promise((resolve,reject)=>{
   const reader=new FileReader()
   reader.onload=()=>resolve(reader.result)
   reader.onerror=()=>reject(Error('Не удалось прочитать файл.'))
   reader.readAsDataURL(file)
  })
  const img=new Image()
  img.src=source
  try{await img.decode()}catch{throw Error('Изображение повреждено.')}
  if(!img.naturalWidth||img.naturalWidth>4096||img.naturalHeight>4096)throw Error('Максимальный размер изображения — 4096 × 4096.')
  const size=Math.min(img.naturalWidth,img.naturalHeight),c=document.createElement('canvas')
  c.width=c.height=128
  const ctx=c.getContext('2d')
  ctx.fillStyle='#323a40';ctx.fillRect(0,0,128,128)
  ctx.drawImage(img,(img.naturalWidth-size)/2,(img.naturalHeight-size)/2,size,size,0,0,128,128)
  const result=c.toDataURL('image/jpeg',.84)
  if(result.length>51200||!allowedImage.test(result))throw Error('Файл не удалось сохранить. Попробуйте другое изображение.')
  return result
 }
 return {presets,presetAvatar,modes,countryOptions,countryPicker,countryName,flag,stats,chart,crop,total,allowedImage}
})()
