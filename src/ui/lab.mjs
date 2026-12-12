import { mhz, pad, modes, display } from './model.mjs'
import { btn, meta, esc } from './receiver.mjs'
import { activeEntry } from './analysis.mjs'

export const projects = [
  ['Ship traffic','AIS',161975000,'NFM','Plot vessel reports on the sound.','Start with the two marine AIS channels, 161.975 and 162.025 MHz. The station listens on both channels. Watch for MMSI, position and course reports from nearby vessels.','VHF vertical','Vessel tracks'],
  ['Weather fax','WEFAX',8680100,'USB','Pull a weather chart out of shortwave noise.','For the 8682 kHz broadcast, set USB 1.9 kHz below center. Align the slant from the sync pulses and save a strip of the chart.','HF wire','Chart image'],
  ['Satellite pass','ORBIT',145800000,'NFM','Follow the frequency drift across a pass.','Choose an active amateur downlink and verify the next pass. Compare its predicted Doppler shift with the signal trace.','VHF antenna','Doppler plot'],
  ['Weather sensors','ISM',433920000,'NFM','Find the heartbeat of your weather station.','Watch the burst interval from your own sensor. Match the format, then chart decoded temperature or humidity.','UHF whip','Sensor history'],
  ['Hydrogen line','H I',1420405752,'USB','Trace galactic hydrogen at 21 cm.','Use a dish or horn, filter and low-noise amplifier. Integrate spectra on and off the galactic plane, then compare the profiles.','L-band front end','Averaged spectrum'],
  ['Shortwave log','DX',9580000,'AM','Build a listening log across the 31 m band.','Tune across 9.4–9.9 MHz after sunset. Record a station ID and compare the same channel on a different night.','HF wire','Audio & notes']
].map(([name,code,hz,mode,goal,steps,antenna,result],id)=>({name,code,hz,mode,goal,steps,antenna,result,id}))

const ais = r => r.mode==='NFM' && [161975000,162000000,162025000].includes(r.hz)
function vesselList(vessels,now) {
  const items=vessels.map(v=>{
    const location = Number.isFinite(v.lat)&&Number.isFinite(v.lon) ? v.lat.toFixed(4)+', '+v.lon.toFixed(4) : 'No position'
    return `<li><strong>${esc(v.name || v.mmsi)}</strong><small>${esc(v.mmsi)} · ${Math.max(0,Math.round((now-v.seen)/1000))}s</small>
      <div>${location}</div><div>${display(v.speed)} kt · COG ${display(v.track)}° · HDG ${display(v.heading)}°</div></li>`
  }).join('')
  return `<h2>${icon('radio')} Vessels <em>${pad(vessels.length)}</em></h2>
    ${items?'<ul class="vessels">'+items+'</ul>':'<p class="fine">Waiting for valid AIS reports on both marine channels.</p>'}`
}
export function laboratory(s,v,now) {
  const p=projects[v.experiment]
  const decoding=s.running && p.id===0 && ais(s.config)
  const tools=decoding?vesselList(s.vessels??[],now):''
  const action=decoding ? btn('page',0,icon('scope')+' View receiver','','primary') : btn('openLab','',icon('scope',19)+(p.id===0?' Monitor AIS':' Try frequency'),'','primary')
  return `<main class="split lab"><article class="workspace"><div class="bar"><h2>${icon('lab',20)} Radio lab</h2><small>06 field experiments</small></div>
    <div class="deck">${projects.map(q=>btn('experiment',q.id,`<small>Fig. ${pad(q.id+1)} <b>${q.code}</b></small>${plate(q.id)}<h3>${q.name}</h3><p>${q.goal}</p>`,q.name,'tile '+(p.id===q.id?'chosen':''))).join('')}</div>
    </article><aside class="info"><div class="paper ident"><small>Experiment &nbsp;/&nbsp; ${pad(p.id+1)}</small><h1>${p.code}</h1><span>${p.name}</span></div>
    <section>${tools}<h2>Field notes</h2><p>${p.steps}</p>
    ${meta('Starting point',mhz(p.hz)+' MHz')}${meta('Antenna',p.antenna)}${meta('Result',p.result)}
    ${action}${p.id===0?'':'<p class="fine">Listening preset only. No automatic decoding for this experiment.</p>'}
  </section></aside></main>`
}
export function logbook(s,v) {
  const e=activeEntry(s,v)
  const rows=s.journal.map(a=>btn('entry',a.id,`<span>${esc(a.time)}</span><strong>${esc(a.name)}</strong><span>${esc(a.kind)}</span><b>${mhz(a.hz)}</b><span>${esc(a.detail)}</span>`,a.name,'item columns '+(a===e?'selected':''))).join('')
  const action = e && (e.mode==='ADSB'?'View on map':modes.includes(e.mode)?'Tune receiver':'View signal hunt')
  const details = e ? `<div class="paper ident"><small>${esc(e.kind)} &nbsp;/&nbsp; ${esc(e.time)} UTC</small><h1>${mhz(e.hz)} <em>MHz</em></h1><span>${esc(e.name)}</span></div>
    <section>${meta('Mode',esc(e.mode))}${meta('Details',esc(e.detail))}
    ${e.file ? btn('reveal',e.id,icon('arrow')+' Show recording in folder','','outlined') : ''}
    ${btn('recall',e.id,icon('arrow')+action,'','primary')}</section>` :
    '<div class="paper ident"><small>Station history</small><h1>Logbook</h1></div><section><p>Save a recording, pin a track or mark a signal to keep it here.</p></section>'
  return `<main class="split log"><article class="workspace"><div class="bar"><h2>${icon('log',20)} Logbook</h2><small>${pad(s.journal.length)} entries</small><div class="spacer"></div><small>Station · UTC</small></div>
    <section class="entries"><div class="columns"><span>Time</span><span>Name</span><span>Type</span><span>MHz</span><span>Details</span></div>${rows}</section></article>
    <aside class="info">${details}</aside></main>`
}
