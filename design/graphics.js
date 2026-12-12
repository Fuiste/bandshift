// Original console marks and stroke symbols on a 24-unit grid.
const glyph = {
  scope:'M1 13h4l3-9 4 16 3-12 3 5h5',plane:'M2 13l8-4V4q2-5 4 0v5l8 4v3l-8-2v5l3 2v1l-5-1-5 1v-1l3-2v-5l-8 2z',
  hunt:'M12 1v6m0 10v6M1 12h6m10 0h6M20 12a8 8 0 1 0-16 0 8 8 0 1 0 16 0M11 12h2',
  lab:'M9 3h6m-5 0v7L3 20q0 1 1 1h16q1 0 1-1l-7-10V3M7 15h10',
  log:'M4 3h16v18H4zm4 0v18m3-13h6m-6 4h4', keys:'M3 5l7 7-7 7m10 0h8',
  down:'M6 9l6 6 6-6',up:'M6 15l6-6 6 6',right:'M9 6l6 6-6 6',left:'M15 6l-6 6 6 6',
  star:'M12 2l3 6.6 7 .8-5.2 5 1.5 7L12 18l-6.3 3.4 1.5-7-5.2-5 7-.8z',
  receiver:'M11 7h2v2h-2zM8 4q-5 4 0 8M5 1q-8 7 0 14M16 4q5 4 0 8m3-11q8 7 0 14M12 9l-5 13m5-13 5 13M9 18h6',
  hold:'M3 4v16M9 4v16m6-8h7m-4-4v8',pause:'M6 4h4v16H6zm8 0h4v16h-4z',play:'M6 3l14 9-14 9z',stop:'M5 5h14v14H5z',
  expand:'M9 3H3v6m12-6h6v6m-18 6v6h6m6 0h6v-6',collapse:'M3 9h6V3m6 0v6h6M9 21v-6H3m12 6v-6h6',
  plus:'M4 12h16M12 4v16',minus:'M4 12h16',peak:'M2 17l6-9 6 9 4-5 4 5M2 4h20',
  sound:'M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14',silent:'M3 9h4l5-5v16l-5-5H3zM16 9l6 6m-6 0 6-6',
  save:'M5 3h14v18l-7-4-7 4z',clock:'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 6v6l4 2',
  config:'M3 6h11m4 0h3M3 12h3m4 0h11M3 18h10m4 0h4M14 4h4v4h-4zM6 10h4v4H6zm7 6h4v4h-4z',
  arrow:'M3 12h17m-7-7 7 7-7 7',close:'M5 5l14 14M5 19 19 5',clip:'M9 5H5v14h4m6-14h4v14h-4M8 12h8m-4-3v6',
  check:'M3 13l6 6L21 5',bars:'M3 20v-4h2v4zm5 0v-8h2v8zm5 0V8h2v12zm5 0V4h2v16z',pin:'M6 3h12l-2 4v4l3 4H5l3-4V7zM12 15v7',
  layers:'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',swap:'M3 8h17l-5-5M21 16H4l5 5',
  radio:'M3 8h18v13H3zM3 8l16-6M7 12h10M7 16h3m6 0h1',grid:'M3 3h7v7H3zm11 0h7v7h-7zM3 14h7v7H3zm11 0h7v7h-7z',
  restore:'M3 5v6h6M4 10a9 9 0 1 1 1 7M12 7v5l4 2',record:'M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M15 12a3 3 0 1 0-6 0 3 3 0 0 0 6 0'
}
const icon = (id,size=18,fill=false)=>`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" fill="${fill?'currentColor':'none'}" stroke-linejoin="round" stroke-linecap="round"><path d="${glyph[id]}"/></svg>`
const mark = '<svg aria-hidden="true" width="46" height="34" viewBox="0 0 46 34" fill="currentColor"><path d="M0 21l6-12h7L2 31H0zm9 10L23 3h8L17 31zm12 0 9-18h8l-9 18zm12 0 6-12h7l-6 12z"/></svg>'
const times = (n,f)=>Array.from({length:n},(_,i)=>f(i)).join('')
function knob(hz,step) {
  const angle=(Math.round(hz/step)*12+42)%360
  return `<svg viewBox="-76 -76 152 152" aria-hidden="true">
    <defs>
      <linearGradient id="edge" x1="0" y1="0" x2=".4" y2="1"><stop stop-color="#626869"/><stop offset=".56" stop-color="#383b3c"/><stop offset="1" stop-color="#202425"/></linearGradient>
      <linearGradient id="rubber" x2="0" y2="1"><stop stop-color="#3a4042"/><stop offset="1" stop-color="#15181a"/></linearGradient>
    </defs>
    <g stroke="#21272b">${times(60,i=>`<path stroke-width="${i%5?.95:2}" transform="rotate(${6*i})" d="M0 -60v-${i%5?5:11}"/>`)}</g>
    <circle r="56" fill="#acaea7"/><circle cy="1" r="54" fill="#101619"/>
    <g transform="rotate(${angle})">
    <circle r="51" fill="url(#edge)"/><circle r="49.5" stroke="#121718" stroke-width="6" stroke-dasharray="1.7 1.6" fill="none"/>
    <circle r="45" stroke="#0b1013" stroke-width="1.7" fill="url(#rubber)"/>
    ${times(14,i=>`<circle r="${10+2*i}" stroke="#fff" stroke-opacity=".05" stroke-width=".5" fill="none"/>`)}
    <path d="M-3 -47h6v20h-6z" fill="#ff6228"/></g>
  </svg>`
}
function mast() {
  return `<svg class="mast" viewBox="0 0 146 112" aria-hidden="true">
    <defs><pattern id="hatch" width="4" height="4" patternUnits="userSpaceOnUse"><path d="M1 1h1" stroke="#a0b2bc" stroke-width="1"/></pattern></defs>
    <path d="M26 112L82 0h64v112" fill="url(#hatch)" opacity=".36"/>
    <g fill="none" stroke="#7a919f" stroke-width=".7">
    ${times(5,i=>`<circle cx="83" cy="37" r="${11+i*10}" opacity="${.67-i*.085}"/>`)}
    <path d="M18 37h125M83 1v105M38 62l91-50M37 11l91 53" stroke-dasharray="2 4"/>
    <path d="M83 38L20 114m63-76 58 76M83 60l-39 55m39-55 36 55"/>
    </g>
    <g stroke="#cbd1ce" stroke-width="1.25">
    <path d="M82 37l-17 79h36L84 37z" fill="#202932"/>
    <path d="M82 46l5 7-10 10 15 12-23 20 30 17M84 46l-5 7 10 10-15 12 23 20-30 17M77 63h12M74 75h18M69 95h28M83 40v78M77 50h12M71 73h24" fill="none"/>
    </g>
    <g stroke="#ff652d" fill="none" stroke-width="1.8">
    <path d="M75 29q-7 8 0 16m16-16q7 8 0 16M70 24q-12 13 0 26m26-26q12 13 0 26"/>
    <circle cx="83" cy="37" r="3" fill="#ff652d"/></g></svg>`
}
