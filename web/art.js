const paths={
 more:'M5 12h.1m6.9 0h.1m6.9 0h.1',
 menu:'M4 7h16M4 12h16M4 17h16',
 close:'M6 6l12 12M18 6 6 18',
 back:'M20 12H4m6 6-6-6 6-6',
 home:'M3 10h4V4h4v6h3V4h4v6h3l-3 4v5H6v-5z M4 21h16',
 core:'M6 2c0 10 12 10 12 20M18 2c0 10-12 10-12 20M7 5h10M7 19h10M10 9h4M10 15h4',
 lab:'M9 3h6M10 3v7L4 19q-1 2 2 2h12q3 0 2-2l-6-9V3M8 14h8',
 bot:'M5 8h14q2 0 2 2v8q0 2-2 2H5q-2 0-2-2v-8q0-2 2-2M12 8V4M11 4h2M8 13v2M16 13v2M1 12v4M23 12v4',
 people:'M15 20v-2a6 5 0 0 0-12 0v2M12.5 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0M16 4q6 3 0 7M17 14q5 1 5 6',
 clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
 history:'M3 11a9 9 0 1 1 2 7M3 5v6h6M12 7v6l4 2',
 flip:'M3 7h17l-4-4M21 17H4l4 4',
 file:'M5 2h9l5 5v15H5zM14 2v6h5M9 13h6M9 17h5',
 gear:'M3 6h5m4 0h9M3 18h10m4 0h4M8 4h4v4H8zM13 16h4v4h-4z',
 arrow:'M4 12h16m-6-6 6 6-6 6',plus:'M12 4v16M4 12h16',check:'M4 12l5 5L20 6',
 user:'M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21q0-7 8-7t8 7',
 board:'M3 3h18v18H3zM3 12h18M12 3v18'
}
const icon=k=>'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
Object.assign(paths,{
 playmenu:'M7 4l13 8-13 8z',puzzles:'M4 4h6a3 3 0 1 1 4 0h6v6a3 3 0 1 0 0 4v6H4z',
 learn:'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
 analysis:'M4 20V4m0 16h17M8 15l4-5 4 2 5-7',archive:paths.history,settings:paths.gear,
 online:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M2 12h20M12 2q-9 10 0 20 9-10 0-20',
 friends:paths.people,position:paths.board,local:paths.people,
 home:'M3 11l9-8 9 8v10h-6v-7H9v7H3z'
})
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

function illustration(k){
 return '<svg class="illustration" aria-hidden="true" viewBox="0 0 36 36"><rect class="icon-back" x="3" y="6" width="27" height="27" rx="7"/><rect class="icon-front" x="5" y="3" width="27" height="27" rx="7"/><path d="'+paths[k]+'" transform="translate(8.4 6.4) scale(.84)" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>'
}
