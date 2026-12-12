const btn = (a,v,content,title='',css='',disabled=false)=>`<button class="${css}" data-a="${a}" data-v="${v}" ${title?`aria-label="${title}" title="${title}"`:''} ${disabled?'disabled':''}>${content}</button>`
const escapeName = text=>text.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const dot = '<i class="dot"></i>'
const unit = (n,u)=>`<strong>${n}</strong> <span class="unit">${u}</span>`
const meta = (label,value)=>`<div class="meta"><small>${label}</small><b>${value}</b></div>`
const hzUnit = n=>n>=1e6?trimHz(n)+' MHz':n>=1e3?n/1000+' kHz':n+' Hz'
function header(s){
  return `<header><div class="brand">${mark}Bandshift</div>
    <nav>${pages.map((page,i)=>btn('page',i,icon(['scope','plane','hunt','lab','log'][i],20)+page,page,i===s.page?'current':'')).join('')}</nav>
    <div class="tools">${btn('dialog','command',icon('keys',17)+'<span>Commands</span> <kbd>Ctrl K</kbd>','Command menu','cmd')}
    <div class="utc"><time></time> UTC</div>
    ${btn('dialog','sources',icon('config',21),'Station & sources','settings')}</div>
  </header>`
}
function footer(s) {
  const d=sources[s.source]
  return `<footer><b>${dot} Simulation</b><span>${icon('receiver',15)} Station / Local</span>
    <span>${d.driver} · ${d.rate/1e6} MS/s</span>
    <span class="optional">0 dropped</span>
    ${btn('page',pageFor(s.job),(s.rec!==null?dot+' REC · ':'')+jobLabel[s.job]+' / '+trimHz(s.hz)+' MHz '+s.mode+icon('right',14),'View active receiver','now')}
    ${btn('dialog','shortcuts','<kbd>?</kbd> Shortcuts','','help')}</footer>`
}
function selectBox(a,title,choices,value) {
  return `<label class="option"><small>${title}</small><div><select aria-label="${title}" data-field="${a}">${[...new Set([...choices,value])].sort((x,y)=>x-y).map(hz=>`<option value="${hz}" ${hz===value?'selected':''}>${hzUnit(hz)}</option>`).join('')}</select>${icon('down',15)}</div></label>`
}
const range = (a,title,value,min,max,u)=>`<label class="range"><small>${title}</small><input data-field="${a}" type="range" min="${min}" max="${max}" value="${value}" aria-label="${title}" style="--level:${100*(value-min)/(max-min)}%"><output>${value} ${u}</output></label>`
function side(s) {
  const d=sources[s.source]
  return `<aside class="setup">
    ${btn('dialog','sources',mast()+`<small>${dot} Source 0${s.source+1} &nbsp; / &nbsp; ${d.type}</small><strong>${d.name} ${icon('down',18)}</strong><span>${d.model}</span>`,'Change input source','device')}
    <section class="front">
      <div class="section"><h2>${icon('config',17)}Receiver</h2><small>${route(s)} · ${d.rate/1e6} MS/s</small></div>
      <div class="modes">${Object.keys(modes).map(m=>btn('mode',m,m,m,s.mode===m?'active':'')).join('')}</div>
      <div class="options">${selectBox('bw','Bandwidth',s.mode==='WFM'?[100000,150000,180000,200000]:[500,2400,2700,6000,9000,12500,25000],s.bw)}${selectBox('step','Step',[10,100,1000,5000,10000,12500,25000,50000,100000,200000],s.step)}</div>
      ${range('gain','RF gain',s.gain,0,d.maxGain,'dB')}
      ${range('squelch','Squelch',s.squelch,-110,-10,'dB')}
    </section>
    <section class="memory"><div class="section"><h2>${icon('save',17)}Memories <em>${pad(s.bank.length)}</em></h2>
    ${btn('dialog','memory',icon('plus',18),'Add frequency to memories')}</div>
    <div class="bank">${s.bank.map((p,i)=>btn('bookmark',i,`<span>${p.name}</span><b>${fmt(p.hz)}</b><small>${p.mode}</small>`,p.name+' · '+hzUnit(p.hz),selected(s)===p?'tuned':'')).join('')}</div></section>
  </aside>`
}
function panel(s) {
  const v=fmt(s.hz,6), db=selected(s)?-39.2:-52.4, level=clamp(db+s.gain-32,-95,-4)
  return `<div class="paper panel">
    <section class="tune">
      <div class="station"><small>VFO A</small><b>${selected(s)?.name||'Manual tune'}</b>${btn('mem','',icon('star',16,!!selected(s)),selected(s)?'Remove from memories':'Save to memories')}</div>
      <div class="freqline">${btn('dialog','tune',`<span>${v.slice(0,-3)}<i>${v.slice(-3)}</i></span><b>MHz</b>`,'Enter frequency (F)','frequency '+(s.hz>=1e8?'long':'')+(s.hz>=1e9?' longer':''))}
      <div class="nudge">${btn('stepBy',1,icon('up',19),'Tune up')}${btn('stepBy',-1,icon('down',19),'Tune down')}</div></div>
    </section>
    <div class="dial" role="slider" tabindex="0" aria-label="Tuning dial" title="Drag, scroll or use arrow keys to tune" aria-valuenow="${s.hz}" aria-valuemin="${sources[s.source].min}" aria-valuemax="${sources[s.source].max}">${knob(s.hz,s.step)}</div>
    <section class="level"><div class="read"><small>${icon('bars',16,true)} Signal</small> <span>${unit(level.toFixed(1),'dBFS')}</span></div>
      <div class="led" style="--strength:${100+level}%"></div>
      <div class="scale">${['−100','−80','−60','−40','−20','0'].map(n=>'<span>'+n+'</span>').join('')}</div>
      <div class="snr">SNR <b>${(level+86).toFixed(1)} dB</b> <span>Floor <b>−86 dBFS</b></span></div>
    </section>
  </div>`
}
function scopeBar(s){
  return `<div class="bar"><h2>${icon('scope',21)} Spectrum</h2><small class="optional">FFT 65,536</small>
    <div class="spacer"></div>
    ${btn('toggle','peak',icon('peak',16)+' Peak hold','Toggle peak hold',s.peak?'on':'')}
    ${btn('freeze','',icon(s.freeze===null?'pause':'play',14,true)+(s.freeze===null?' Freeze':' Resume'),'Freeze plot only',s.freeze!==null?'on':'')}
    <div class="zoom">${btn('zoom',-1,icon('minus',15),'Zoom out','',!s.zoom)}<span>${hzUnit(scopeSpan(s))}</span>${btn('zoom',1,icon('plus',15),'Zoom in','',s.zoom===5)}</div>
    ${btn('toggle','full',icon(s.full?'collapse':'expand',17),s.full?'Restore layout':'Expand spectrum')}
  </div>`
}
function transport(s){
  return `<div class="transport">
    ${btn('toggle','playing',icon(s.playing?'pause':'play',22,true),s.playing?'Pause listening (space)':'Resume listening (space)','primary listen')}
    ${btn('toggle','muted',icon(s.muted||!s.volume?'silent':'sound',22),'Mute or unmute (M)')}
    <input aria-label="Volume" data-field="volume" value="${s.volume}" type="range" style="--level:${s.muted?0:s.volume}%">
    <div class="wave" title="Seek through the last minute of audio"><canvas id="audio"></canvas><input type="range" min="-60" max="0" value="${-s.rewind}" aria-label="Audio position in seconds" data-field="seek"></div>
    ${btn('rewind',0,dot+(s.rewind?'−'+s.rewind+'s':s.playing?'Live':'Paused'),'Jump to live audio','edge '+(s.rewind?'on':''))}
    ${btn('clip','',icon('clip',18)+' 30s','Save last 30 seconds','outlined')}
    ${btn('record','',s.rec===null?icon('record',18)+' Rec':icon('stop',17,true)+'<span id="elapsed">00:00</span>','Start or stop an audio recording','outlined rec '+(s.rec!==null?'rolling':''))}
  </div>`
}
function receiver(s){
  if(s.job!=='listen')return inactive(s)
  return `<main class="split ${s.full?'expanded':''}"><article class="rx">${panel(s)}${scopeBar(s)}
    <div class="scope"><canvas id="spectrum" aria-label="Simulated spectrum, frequency scale and waterfall. Select to tune."></canvas><div class="cursor"></div></div>
    ${transport(s)}</article>${side(s)}</main>`
}
const screen = s=>header(s)+[receiver,airspace,hunter,laboratory,logbook][s.page](s)+footer(s)
