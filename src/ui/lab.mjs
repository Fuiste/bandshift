import { mhz, pad, modes, display } from './model.mjs'
import { btn, meta, esc } from './receiver.mjs'
import { activeEntry } from './analysis.mjs'

export const projects = [
  ['Ship traffic','AIS',161975000,'NFM','Read vessel reports on the sound.','Start with the two marine AIS channels, 161.975 and 162.025 MHz. The station listens on both channels. Watch for MMSI, position and course reports from nearby vessels.','VHF vertical','Vessel reports'],
  ['Weather fax','WEFAX',8680100,'USB','Pull a weather chart out of shortwave noise.','For the 8682 kHz broadcast, set USB 1.9 kHz below center. Align the slant from the sync pulses and save a strip of the chart.','HF wire','Chart image'],
  ['Satellite pass','ORBIT',145800000,'NFM','Follow the frequency drift across a pass.','Choose an active amateur downlink and verify the next pass. Compare its predicted Doppler shift with the signal trace.','VHF antenna','Peak offset trace'],
  ['Weather sensors','ISM',433920000,'NFM','Find the heartbeat of your weather station.','Watch the burst interval from your own sensor. Check decoded temperature and humidity against the readings on its display.','UHF whip','Sensor readings'],
  ['Hydrogen line','H I',1420405752,'USB','Trace galactic hydrogen at 21 cm.','Use a dish or horn, filter and low-noise amplifier. Integrate spectra on and off the galactic plane, then compare the profiles.','L-band front end','Averaged spectrum'],
  ['Shortwave log','DX',9580000,'AM','Build a listening log across the 31 m band.','Tune across 9.4–9.9 MHz after sunset. Record a station ID and compare the same channel on a different night.','HF wire','Audio & notes']
].map(([name,code,hz,mode,goal,steps,antenna,result],id)=>({name,code,hz,mode,goal,steps,antenna,result,id}))

const ais = r => r.mode==='NFM' && [161975000,162000000,162025000].includes(r.hz)
function vesselList(vessels,now) {
  const items=vessels.map(v=>{
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}const location = Number.isFinite(v.lat)&&Number.isFinite(v.lon) ? v.lat.toFixed(4)+', '+v.lon.toFixed(4) : 'No position'
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}return `<li><strong>${esc(v.name || v.mmsi)}</strong><small>${esc(v.mmsi)} · ${Math.max(0,Math.round((now-v.seen)/1000))}s</small>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}  <div>${location}</div><div>${display(v.speed)} kt · COG ${display(v.track)}° · HDG ${display(v.heading)}°</div></li>`
  }).join('')
  return `<h2>${icon('radio')} Vessels <em>${pad(vessels.length)}</em></h2>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${items?'<ul class="vessels">'+items+'</ul>':'<p class="fine">Waiting for valid AIS reports on both marine channels.</p>'}`
}
function sensorList(sensors,now) {
  const items=sensors.map(v=>`<li><strong>${esc(v.id)} · ${display(v.celsius)} °C</strong>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<small>${esc(v.protocol)} · ${Math.max(0,Math.round((now-v.seen)/1000))}s</small>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<div>${v.humidity!=null?display(v.humidity)+'% RH':'No humidity reading'}</div></li>`).join('')
  return `<h2>${icon('radio')} Sensors <em>${pad(sensors.length)}</em></h2>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${items?'<ul class="vessels">'+items+'</ul>':'<p class="fine">Waiting for an AcuRite 00592TXR report on 433.92 MHz.</p>'}`
}
const notes=[
  '',
  'A 1,500 Hz audio tone is black and 2,300 Hz is white. Adjust phase to align the page edge, then slant to straighten vertical lines. Export keeps up to 20 minutes.',
  'The trace follows the strongest bin within 15 kHz of the receiver, at least 8 dB above the local median. A drift alone cannot identify a satellite.',
  '',
  'Collect an off-source average and set it as the reference. Point at the target without changing the gain. The plot shows the power ratio in dB. A spectral peak alone cannot confirm hydrogen.',
  ''
]
export function laboratory(s,v,now,desk) {
  const p=projects[v.experiment]
  const matched=s.running && (p.id===0?ais(s.config):s.config.hz===p.hz&&s.config.mode===p.mode)
  const instrument=matched && desk.active && v.instrument
  const tools=matched && p.id===0?vesselList(s.vessels??[],now):matched && p.id===3?sensorList(s.sensors??[],now):''
  const action=matched ? btn('page',0,icon('scope')+' View receiver','','primary')
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}: btn('openLab','',icon('scope',19)+[' Monitor AIS',' Receive fax',' Trace carrier',' Monitor sensors',' Integrate spectrum',' Try frequency'][p.id],'','primary')
  const deck=`<article class="workspace"><div class="bar"><h2>${icon('lab',20)} Radio lab</h2><small>06 field experiments</small></div>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<div class="deck">${projects.map(q=>btn('experiment',q.id,`<small>Fig. ${pad(q.id+1)} <b>${q.code}</b></small>${plate(q.id)}<h3>${q.name}</h3><p>${q.goal}</p>`,q.name,'tile '+(p.id===q.id?'chosen':''))).join('')}</div></article>`
  return `<main class="split lab">${instrument?desk.panel():deck}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<aside class="info"><div class="paper ident"><small>Experiment &nbsp;/&nbsp; ${pad(p.id+1)}</small><h1>${p.code}</h1><span>${p.name}</span></div>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<section>${tools}<h2>Field notes</h2><p>${p.steps}</p>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${meta('Starting point',mhz(p.hz)+' MHz')}${meta('Antenna',p.antenna)}${meta('Result',p.result)}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${instrument?'<p class="fine">'+notes[p.id]+'</p>':''}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${matched&&desk.active&&!instrument?btn('instrument','',icon('scope')+' Open instrument','','outlined'):''}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${action}
  </section></aside></main>`
}
export function logbook(s,v) {
  const e=activeEntry(s,v)
  const rows=s.journal.map(a=>btn('entry',a.id,`<span>${esc(a.time)}</span><strong>${esc(a.name)}</strong><span>${esc(a.kind)}</span><b>${mhz(a.hz)}</b><span>${esc(a.detail)}</span>`,a.name,'item columns '+(a===e?'selected':''))).join('')
  const action = e && (e.mode==='ADSB'?'View on map':modes.includes(e.mode)?'Tune receiver':'View signal hunt')
  const details = e ? `<div class="paper ident"><small>${esc(e.kind)} &nbsp;/&nbsp; ${esc(e.time)} UTC</small><h1>${mhz(e.hz)} <em>MHz</em></h1><span>${esc(e.name)}</span></div>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<section>${meta('Mode',esc(e.mode))}${meta('Details',esc(e.detail))}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}${btn('recall',e.id,icon('arrow')+action,'','primary')}</section>` :
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}'<div class="paper ident"><small>Station history</small><h1>Logbook</h1></div><section><p>Add a listening note, save a recording, pin a track or mark a signal to keep it here.</p></section>'
  return `<main class="split log"><article class="workspace"><div class="bar"><h2>${icon('log',20)} Logbook</h2><small>${pad(s.journal.length)} entries</small><div class="spacer"></div><small class="optional">Station · UTC</small>${btn('dialog','note',icon('plus',16)+' Add note','Add listening note','outlined',s.config.job!=='listen')}</div>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<section class="entries"><div class="columns"><span>Time</span><span>Name</span><span>Type</span><span>MHz</span><span>Details</span></div>${rows}</section></article>
    ${e.file&&e.kind==='Audio'?btn('preview',e.id,icon('play',16,true)+' Play audio','','outlined'):''}
    ${e.file&&e.kind==='I/Q'?btn('replay',e.id,icon('play',16,true)+' Replay I/Q','','outlined'):''}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}<aside class="info">${details}</aside></main>`
}



