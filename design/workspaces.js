const taskButton=(s,job,action)=>s.job===job
  ?btn('return','',icon('restore',16)+' Restore '+trimHz(back(s).hz)+' MHz','Stop task and restore receiver','outlined')
  :btn(action,'',icon('play',14,true)+(job==='adsb'?'Start ADS-B':'Start hunt'),'Review receiver change','primary')
const sourceStamp=(s,job)=>`<small class="stamp">${s.job===job?dot+' Active':'Sample replay'}</small>`
function inactive(s) {
  return `<main class="idle"><section><small>Input 0${s.source+1} / ${sources[s.source].name}</small>
    <h1>${jobLabel[s.job]} in progress</h1><p>The tuner is at ${trimHz(s.hz)} MHz. Returning to ${trimHz(back(s).hz)} MHz will stop ${jobLabel[s.job]}.</p>
    <div>${btn('page',pageFor(s.job),'View '+jobLabel[s.job],'','outlined')}${btn('return','',icon('restore')+' Restore receiver','','primary')}</div></section></main>`
}
const aircraftPath='M0 -16 Q2 -16 2 -10 L2 -5 13 3 13 6 2 2 1.5 10 6 13 6 15 0 13 -6 15 -6 13 -1.5 10 -2 2 -13 6 -13 3 -2 -5 -2 -10 Q-2 -16 0 -16'
const aircraft=(f,i,s)=>`<button class="contact ${s.flight===i?'tracked':''}" aria-label="Inspect ${f.id}" data-a="flight" data-v="${i}" style="--track:${f.track}deg;--trail:${40+f.speed*.23}px">
  <i></i><svg viewBox="-18 -18 36 36"><path fill="currentColor" d="${aircraftPath}"/></svg>
  <span>${f.id}${s.flight===i?`<br>${f.alt/100} ${f.roc<0?'↘':'↗'} ${f.speed}`:''}</span></button>`
const comma=n=>n.toLocaleString('en-US')
function airspace(s){
  const f=flights[s.flight]
  return `<main class="split flight"><article class="workspace">
  <div class="bar"><h2>${icon('plane',20)}Airspace</h2>${sourceStamp(s,'adsb')}<div class="spacer"></div><small class="optional">1090 MHz</small>${taskButton(s,'adsb','adsb')}</div>
  <div class="map"><canvas id="sound"></canvas>${flights.map((f,i)=>aircraft(f,i,s)).join('')}
    <div class="maptools">${btn('mapZoom',.2,icon('plus'),'Zoom in','',s.mapZoom>=2)}${btn('mapZoom',-.2,icon('minus'),'Zoom out','',s.mapZoom<=1)}${btn('toggle','rings',icon('hunt'),'Range rings',s.rings?'on':'')}</div>
    <div class="bearing">N<i></i></div>
    <div class="region">Puget Sound &nbsp;/&nbsp; WA <small>USGS · illustrative relief</small></div>
  </div></article><aside class="inspector">
  <div class="paper ident"><div class="section"><small>Mode S &nbsp;/&nbsp; ${f.hex}</small>${btn('pin','',icon('pin',17),'Log track')}</div>
    <h1>${f.id}</h1><span>${f.type}</span>
    <svg aria-hidden="true" class="jet" viewBox="-18 -18 36 36"><path d="${aircraftPath}"/><path d="M0-14V14M-12 4L0-2 12 4M-5 14L0 12 5 14" fill="none" stroke="#eeeade" stroke-width=".25"/><path d="M-7-2h2v5h-2zm12 0h2v5H5z"/></svg>
  </div>
  <section class="telemetry"><div class="facts">${meta('Altitude',unit(comma(f.alt),'ft'))}${meta('Speed',unit(f.speed,'kt'))}${meta('Track',f.track+'°')}${meta('Vertical',unit((f.roc>0?'+':'')+f.roc,'ft/min'))}</div>
  <div class="profile"><small>Altitude / 5 min</small>${spark(f.roc,1)}</div></section>
  <div class="section"><h2>${icon('plane',17)}Aircraft <em>${flights.length}</em></h2><small>ft &nbsp; / &nbsp; kt</small></div>
  <div class="list">${flights.map((a,i)=>btn('flight',i,`<span style="transform:rotate(${a.track}deg)">${icon('plane',16,true)}</span><strong>${a.id}</strong><b>${comma(a.alt)}</b><b>${a.speed}</b>`,'Select '+a.id,'item '+(i===s.flight?'selected':''))).join('')}</div>
  </aside></main>`
}
function spark(rate,mode) {
  const points=Array.from({length:76},(_,i)=>[i*4,mode?30+rate/1250*(35-i)*.7+Math.sin(i/9)*3+noise(i)*1.8:54-(i%Math.max(4,rate)<2?34:1)*(.3+noise(i)*.9)-noise(i)*6])
  const path=points.map(([x,y])=>x+','+y.toFixed(1)).join(' ')
  return `<svg viewBox="0 0 300 60" preserveAspectRatio="none"><path fill="#ff63291c" d="M0 60 L${path} L300 60Z"/><polyline points="${path}" fill="none" stroke="#ff723f" stroke-width="1.6"/></svg>`
}
function mapChart(el,s) {
  const [c,w,h]=frameCanvas(el),z=s.mapZoom
  const project=(lat,lon)=>[w/2+(lon+122.38)*w*z/1.48,h/2-(lat-47.57)*w*z/(1.48*.674)]
  c.save();c.translate(w*(1-z)/2,h*(1-z)/2);sound(c,w*z,h*z);c.restore()
  if(s.rings) {
    const [x,y]=project(47.57,-122.38)
    const nm=w*z/(1.48*.674*60)
    c.textAlign='center';c.font='11px Code'
    for(const n of [5,10,15,20,25,30]) {
      c.strokeStyle='#b7c8d373';c.lineWidth=.85;c.setLineDash([3,4]);c.beginPath();c.arc(x,y,n*nm,0,Math.PI*2);c.stroke()
      c.fillStyle='#acbfce';c.fillText(n+' NM',x-n*nm*.866,y+n*nm*.5-4)
    }
    c.setLineDash([]);c.beginPath();c.arc(x,y,5,0,Math.PI*2);c.fillStyle=orange;c.fill()
    c.beginPath();c.arc(x,y,10,0,Math.PI*2);c.strokeStyle=orange;c.stroke()
  }
  for(const [lat,lon,id] of [[47.45,-122.31,'SEA'],[47.91,-122.28,'PAE'],[47.53,-122.30,'BFI'],[47.27,-122.58,'TIW']]){
    const [x,y]=project(lat,lon)
    c.fillStyle='#a6bbc9';c.fillRect(x-2,y-3,4,8);c.font='11px Code';c.textAlign='left';c.fillText(id,x+7,y+5)
  }
  el.parentNode.querySelectorAll('.contact').forEach((button,i)=>{
    const f=flights[i], [x,y]=project(f.lat,f.lon)
    button.style.left=x+'px';button.style.top=y+'px'
    button.classList.toggle('west',x>w-110||i===6||i===1)
  })
}
function hunter(s) {
  const b=bursts[s.burst],results=bursts.filter(v=>v.snr>=s.threshold)
  return `<main class="split hunter"><article class="workspace">
    <div class="bar"><h2>${icon('hunt',19)} Signal hunt</h2>${sourceStamp(s,'hunt')}<div class="spacer"></div>
    <small class="optional">433.520 – 434.320 MHz</small>${taskButton(s,'hunt','hunt')}</div>
    <section class="chart"><canvas id="raster" aria-label="Burst activity by time and frequency"></canvas></section>
    <div class="filter">${range('threshold','Min. SNR',s.threshold,8,38,'dB')}<small>${results.length} signals / 90 s</small></div>
  </article><aside class="inspector">
    <div class="paper ident"><div class="section"><small>Signal &nbsp;/&nbsp; ${pad(b.id+1)}</small>${btn('pin','',icon('pin',17),'Log signal')}</div>
    <h1>${b.hz%1000?fmt(b.hz,4):fmt(b.hz)} <em>MHz</em></h1><span>Repeating burst</span></div>
    <section class="telemetry"><div class="facts">${meta('SNR',unit(b.snr,'dB'))}${meta('Duration',unit(b.width,'s'))}${meta('Interval',unit(b.period,'s'))}</div>
    <div class="profile"><small>Pulse train</small>${spark(b.period,0)}</div>
    ${btn('openBurst','',icon('scope')+' Tune receiver','','outlined')}</section>
    <div class="section"><h2>${icon('bars',15,true)} Detected <em>${pad(results.length)}</em></h2><small>MHz / SNR</small></div>
    <div class="list">${results.map(a=>btn('burst',a.id,`<small>${pad(a.id+1)}</small><strong>${trimHz(a.hz)}</strong><i style="--pct:${a.snr*2.45}%"></i><b>${a.snr} dB</b>`,'Inspect '+trimHz(a.hz),'item '+(b.id===a.id?'selected':''))).join('')}</div>
  </aside></main>`
}
function burstChart(el,s) {
  const [c,w,h]=frameCanvas(el), side=58, bottom=35,top=48,dx=(w-side-14)/800000,dy=(h-bottom-top)/90
  c.fillStyle='#10171e';c.fillRect(0,0,w,h)
  c.textAlign='center';c.font='11px Code';c.fillStyle=steel
  for(let i=0;i<8;i++){
    const x=side+dx*i*100000
    line(c,x,top,x,h-bottom,'#32414d');c.fillText((433.52+i*.1).toFixed(3),x,h-14)
  }
  c.textAlign='right';c.fillText('MHz',w-14,h-14)
  for(let i=0;i<=9;i++){
    const y=top+i*10*dy
    line(c,side,y,w-14,y,'#33414c');c.fillText(i?'−'+i*10+'s':'now',44,y+3)
  }
  const n=Math.floor(w*h/6)
  for(let i=0;i<n;i++) {
    c.fillStyle=noise(i)>.82?'#4a6e8440':'#3c58732d'
    c.fillRect(side+noise(i,2)*(w-side-14),top+noise(i,1)*(h-bottom-top),1,1)
  }
  for(const b of bursts) {
    const x=side+dx*(b.hz-433520000),selected=s.burst===b.id, active=b.snr>=s.threshold
    const width=(7+b.width*18)*dx*1000
    if(selected){
      c.fillStyle='#ff632912';c.fillRect(x-width,top,width*2,90*dy)
      for(const X of [x-width,x+width])line(c,X,top,X,h-bottom,'#ff632999')
    }
    c.textAlign='center';c.fillStyle=selected?orange:active?'#455866':'#202c36'
    c.fillRect(x-17,13,34,24);c.fillStyle=selected?'#10171e':active?ivory:'#798c99';c.fillText(pad(b.id+1),x,29)
    for(let y=b.offset%b.period;y<90;y+=b.period) {
      const start=top+y*dy
      for(let t=0;t<b.width*dy+2 && start+t<h-bottom;t++){
        for(let p=-width*1.2;p<width*1.2;p++){
          const strength=bell(p/(width*.78))*(noise(p|0,t+y)*.6+.65)*b.snr/32
          c.fillStyle=selected?'#ff702f':ivory;c.globalAlpha=clamp(strength*(active?1.1:.25),0,1);c.fillRect(x+p,start+t,1.1,1.1)
        }
      }
      c.globalAlpha=1
      if(selected)line(c,x-width*.45,start+1,x+width*.45,start+1,'#ffdeaa',1)
    }
  }
}
function laboratory(s) {
  const p=projects[s.experiment]
  return `<main class="split lab"><article class="workspace"><div class="bar"><h2>${icon('lab',20)} Radio lab</h2><small>06 field experiments</small></div>
  <div class="deck">${projects.map(q=>btn('experiment',q.id,`<small>Fig. ${pad(q.id+1)} <b>${q.code}</b></small>${plate(q.id)}<h3>${q.name}</h3><p>${q.goal}</p>`,q.name,'tile '+(p.id===q.id?'chosen':''))).join('')}</div>
  </article><aside class="info"><div class="paper ident"><small>Experiment &nbsp;/&nbsp; ${pad(p.id+1)}</small><h1>${p.code}</h1><span>${p.name}</span></div>
  <section><h2>Field notes</h2><p>${p.steps}</p>
    ${meta('Starting point',trimHz(p.hz)+' MHz')}${meta('Antenna',p.antenna)}${meta('Result',p.result)}
    ${btn('openLab','',icon('scope',19)+' Try frequency','','primary')}<p class="fine">Opens the receiver at the suggested frequency. Decoder concepts only.</p>
  </section></aside></main>`
}
function logbook(s){
  const e=s.journal[s.entry]
  return `<main class="split log"><article class="workspace"><div class="bar"><h2>${icon('log',20)} Logbook</h2><small>${pad(s.journal.length)} entries</small><div class="spacer"></div><small>This session · UTC</small></div>
  <section class="entries"><div class="columns"><span>Time</span><span>Name</span><span>Type</span><span>MHz</span><span>Details</span></div>
  ${s.journal.map((a,i)=>btn('entry',i,`<span>${a.time}</span><strong>${a.name}</strong><span>${a.kind}</span><b>${trimHz(a.hz)}</b><span>${a.detail}</span>`,a.name,'item columns '+(i===s.entry?'selected':''))).join('')}
  </section></article>
  <aside class="info"><div class="paper ident"><small>${e.kind} &nbsp;/&nbsp; ${e.time} UTC</small><h1>${trimHz(e.hz)} <em>MHz</em></h1><span>${e.name}</span></div><section>
    <div class="tape">${e.kind==='Track'?spark(flights.find(f=>f.id===e.name)?.roc||0,1):e.kind==='Marker'?spark(bursts.find(b=>b.hz===e.hz)?.period||12,0):'<canvas id="strip"></canvas>'}</div>
    ${meta('Mode',e.mode)}${meta('Details',e.detail)}${btn('recall','',icon('arrow')+(e.kind==='Track'?'View on map':'Tune receiver'),'','primary')}
    <p class="fine">Simulated session. Entries reset when you reload the design.</p>
  </section></aside></main>`
}
