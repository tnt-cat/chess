// Original silhouettes with a common stepped base and separate inset highlights.
const shapes={
 p:'<path d="M16 43q1-6 6-10l1-5a5 5 0 0 1-1-8 9 9 0 1 1 12 0 5 5 0 0 1-1 8l1 5q5 4 6 10Z"/><path class="line" d="M22 27h12"/>',
 r:'<path d="M11 8h8v7h5V8h8v7h5V8h8v14l-6 5v10l3 6H14l3-6V27l-6-5Z"/><path class="line" d="M13 22h30M18 27h20M18 37h20"/>',
 n:'<path d="M13 43q1-7 11-14 5-4 5-9l-5 6-10 5-5-4 3-8 9-10 1-6 7 4 5-3 1 6q13 7 9 33Z"/><path class="line" d="M34 14q9 8 5 24M15 25l1-1M21 17l3-1"/>',
 b:'<path d="M14 43q1-5 8-8-14-12 6-26 20 14 6 26 7 3 8 8Z"/><circle cx="28" cy="8" r="4"/><path class="line" d="M34 15l-8 11M21 34h14M19 38h18"/>',
 q:'<path d="M16 36 7 15l12 11-2-17 9 16 2-20 3 20 8-16-2 17 12-11-9 21 2 7H14Z"/>'+[[7,15],[17,9],[28,5],[39,9],[49,15]].map(([x,y])=>'<circle cx="'+x+'" cy="'+y+'" r="2.7"/>').join('')+'<path class="line" d="M16 35q12-5 24 0M16 39q12-5 24 0"/>',
 k:'<path d="M26 3h4v4h4v4h-4v4q6 2 4 9 5-11 12-5 8 7-5 18l1 6H14l1-6Q2 26 10 19q7-6 12 5-2-7 4-9v-4h-4V7h4Z"/><path class="line" d="M22 24l6 8 6-8M15 36q13-6 26 0M16 40q12-5 24 0"/>'
}
function piece(t,c){
 const dark=c==='b'
 return '<svg aria-hidden="true" class="man '+(dark?'black':'white')+'" viewBox="0 0 56 56" fill="'+(dark?'#29292c':'#fffdf4')+'" stroke="#161619" stroke-width="2.15" stroke-linejoin="round" stroke-linecap="round">'+shapes[t]+'<path d="M14 42h28l3 4v4H11v-4z"/><path class="line" d="M15 43h26"/><path d="M12 48h32" stroke="'+(dark?'#131315':'#d4cfc3')+'" stroke-width="2"/></svg>'
}

const pcIconKeys=["puzzle","book-open","house","play","chart-no-axes-combined","history","flask-conical","network","sliders-horizontal","rapid","bullet","blitz","loss","draw","win","flame","user-plus","flag","handshake","ellipsis","lightbulb","brilliant","great","good","book","best","inaccuracy","mistake","blunder","miss","mate","capture","online","robot","local","friends","evo-start","evo-apex","evo-lower1","evo-lower2","evo-lower3","evo-alpha","evo-recovery","evo-cross","evo-solve","evo-fork","evo-pin","evo-tactic","evo-next","ui-go","ui-flip","ui-file","ui-player","skill-human"]
const pcIconAliases={"home":"house","playmenu":"play","puzzles":"puzzle","learn":"book-open","analysis":"chart-no-axes-combined","archive":"history","core":"network","lab":"flask-conical","settings":"sliders-horizontal","online":"online","friends":"friends","bot":"robot","local":"local","position":"puzzle","people":"friends","clock":"rapid","flip":"ui-flip","file":"ui-file","gear":"sliders-horizontal","arrow":"ui-go","plus":"user-plus","check":"good","board":"local","user":"ui-player"}
function pcIcon(key){const k=pcIconAliases[key]||key;return pcIconKeys.includes(k)?'<img class="pc-icon" src="assets/illustrated/'+k+'.webp" alt="" aria-hidden="true">':''}

const icon=pcIcon
