// Design fixtures. Frequencies are integer Hz. No I/O, timers or real station data.
const pages = ['Receiver', 'Flights', 'Signal hunt', 'Lab', 'Logbook']
const modes = { WFM:150000, NFM:12500, AM:9000, USB:2700, LSB:2700, CW:500 }
const preset = (name, hz, mode) => ({name,hz,mode})
const presets = [
  preset('KUOW-FM',94900000,'WFM'), preset('KEXP',90300000,'WFM'),
  preset('Classical KING',98100000,'WFM'), preset('Weather radio',162550000,'NFM'),
  preset('AM broadcast',1000000,'AM'), preset('Shortwave · 31 m',9580000,'AM'),
  preset('20 m band',14230000,'USB'), preset('Time signal',10000000,'AM')
]
const sources = [
  {name:'Nooelec', model:'NESDR SMArt v5', type:'USB', driver:'RTL-SDR', rate:2400000, min:100000, max:1750000000, hf:'Direct Q', gain:32, maxGain:49},
  {name:'SDRplay', model:'RSP · example profile', type:'USB', driver:'SoapySDR', rate:2000000, min:100000, max:1800000000, hf:'Tuner', gain:24, maxGain:40},
  {name:'Remote', model:'VHF receiver', type:'TCP', driver:'rtl_tcp', rate:2048000, min:24000000, max:1000000000, gain:18, maxGain:40}
]
const flights = [
  // ident, lat, lon, track, altitude, speed, vertical rate, type, hex
  ['ASA428',47.687,-122.19,155,12400,296,-840,'B737-900','A53C41'],
  ['DAL182',47.391,-122.54,32,6600,227,-580,'A321neo','A28DA0'],
  ['SKW3721',47.815,-122.66,212,18100,351,1230,'E175','A45D71'],
  ['UAL721',47.304,-122.05,270,24100,418,970,'B737-800','A80521'],
  ['N821RP',47.618,-122.83,87,3500,130,0,'C172','AB3314'],
  ['SWA352',47.829,-122.324,187,9200,260,-670,'B737 MAX 8','AC023A'],
  ['ASA905',47.548,-122.37,351,2400,169,950,'B737-800','AA9F12'],
  ['QXE2231',47.515,-122.024,74,14800,319,910,'E175','A173F1'],
  ['FFT123',47.327,-122.741,304,19900,363,720,'A320neo','A46721'],
  ['N122BC',47.782,-121.95,260,4100,120,0,'DA40','A05AB1']
].map(([id,lat,lon,track,alt,speed,roc,type,hex])=>({id,lat,lon,track,alt,speed,roc,type,hex}))
const bursts = [
  [433920000,38,1.2,12,80],[433812500,24,.4,7,64],[434115000,29,.8,16,76],
  [433637000,18,2.5,23,55],[434252000,14,1.8,19,58],[433724000,11,.6,8,43]
].map(([hz,snr,width,period,offset],id)=>({hz,snr,width,period,offset,id}))
const projects = [
  ['Ship traffic','AIS',161975000,'NFM','Plot vessel reports on the sound.','Start with the two marine AIS channels, 161.975 and 162.025 MHz. A dual-channel decoder can share a single passband.','VHF vertical','Vessel tracks'],
  ['Weather fax','WEFAX',8680100,'USB','Pull a weather chart out of shortwave noise.','For the 8682 kHz broadcast, set USB 1.9 kHz below center. Align the slant from the sync pulses and save a strip of the chart.','HF wire','Chart image'],
  ['Satellite pass','ORBIT',145800000,'NFM','Follow the frequency drift across a pass.','Choose an active amateur downlink and verify the next pass. Compare its predicted Doppler shift with the signal trace.','VHF antenna','Doppler plot'],
  ['Weather sensors','ISM',433920000,'NFM','Find the heartbeat of your weather station.','Watch the burst interval from your own sensor. Match the format, then chart decoded temperature or humidity.','UHF whip','Sensor history'],
  ['Hydrogen line','H I',1420405752,'USB','Trace galactic hydrogen at 21 cm.','Use a dish or horn, filter and low-noise amplifier. Integrate spectra on and off the galactic plane, then compare the profiles.','L-band front end','Averaged spectrum'],
  ['Shortwave log','DX',9580000,'AM','Build a listening log across the 31 m band.','Tune across 9.4–9.9 MHz after sunset. Record a station ID and compare the same channel on a different night.','HF wire','Audio & notes']
].map(([name,code,hz,mode,goal,steps,antenna,result],id)=>({name,code,hz,mode,goal,steps,antenna,result,id}))
const story = (name,hz,mode,kind,detail,time) => ({name,hz,mode,kind,detail,time})
const initial = {
  page:0, source:0, hz:94900000, mode:'WFM', bw:150000, step:100000, gain:32, squelch:-90, volume:64,
  job:'listen', playing:true, muted:false, rec:null, zoom:0, peak:false, freeze:null, full:false, rewind:0,
  bank:presets, flight:0, mapZoom:1, rings:true, threshold:15, burst:0, experiment:0, entry:0,
  dialog:null, notice:'', journal:[
    story('Repeating pulse',433920000,'NFM','I/Q','00:12 · 2.4 MS/s','17:55:36'),
    story('Shortwave · 31 m',9580000,'AM','Audio','01:34 · mono','17:28:12'),
    story('ASA428',1090000000,'ADS-B','Track','12,400 ft · 296 kt','16:45:01'),
    story('KUOW-FM',94900000,'WFM','Audio','00:30 · stereo','16:21:09')
  ]
}
const fmt = (n,d=3) => (n/1e6).toFixed(d)
const trimHz = n => String(+(n/1e6).toFixed(6))
const pad = n=>String(n).padStart(2,'0')
const duration = t=>pad(Math.floor(t/60))+':'+pad(Math.floor(t%60))
const jobLabel = {listen:'Receiver',adsb:'ADS-B',hunt:'Signal hunt'}
const selected = s=>s.bank.find(p=>p.hz===s.hz && p.mode===s.mode)
const route = s=>s.hz<25000000 ? (sources[s.source].hf??'Tuner') : 'Tuner'
const channel = (hz,mode,job='listen')=>({hz,mode,job})
const scopeSpan = s=>Math.min(sources[s.source].rate, s.job==='hunt'?800000:s.hz<25000000?240000:2400000)/(2**s.zoom)
const clamp = (v,min,max)=>Math.min(max,Math.max(min,v))
const air = channel(1090000000,'ADS-B','adsb')
const sweep = channel(433920000,'NFM','hunt')
const fromStation = p=>channel(p.hz,p.mode)
const back = s=>s.previous||fromStation(presets[0])
const remember = s=>({...fromStation(s),source:s.source,step:s.step,bw:s.bw,zoom:s.zoom,playing:s.playing,gain:s.gain})
const pageFor = job=>({listen:0,adsb:1,hunt:2})[job]
const available = (source,hz)=>hz>=sources[source].min && hz<=sources[source].max
const defaultStep = (mode,hz)=> mode==='WFM'?100000:mode==='NFM'?12500:mode==='AM'?(hz<2e6?10000:5000):100
const logEntry = (s,e)=>({...s,journal:[e,...s.journal],entry:0,notice:'Saved to logbook'})
const saveAudio = (s,t,time)=>logEntry({...s,rec:null},story(selected(s)?.name||trimHz(s.hz)+' MHz',s.hz,s.mode,'Audio',duration(t)+' · preview',time))

// Planning has three outcomes. Viewing another workspace cannot produce a plan.
function plan(s,to) {
  const source=to.source??s.source
  if (!available(source,to.hz)) return {kind:'unsupported',to,source}
  const differences=[
    source!==s.source && 'source',
    to.job!==s.job && 'task',
    s.source===source && route(s)!==route({...s,...to}) && 'input path',
    s.rec!==null && 'recording'
  ].filter(Boolean)
  return {kind:differences.length?'handoff':'ready',to:{...to,source},differences}
}
function applyPlan(s,to,t,time) {
  const origin=s.rec===null?s:saveAudio(s,Math.max(1,t-s.rec),time)
  const next=to.job==='listen'
  const listening=next && s.job==='listen'
  const keep=listening && s.mode===to.mode
  const sameSource=to.source===s.source
  return {...origin,...to,dialog:null,page:pageFor(to.job),previous:s.job==='listen'&&!next?remember(s):s.previous,
    playing:to.playing??(listening?s.playing:next),freeze:null,rewind:0,zoom:to.zoom??(listening?s.zoom:0),full:listening&&s.full,
    bw:to.bw??(keep?s.bw:modes[to.mode]||0),step:to.step??(keep&&Math.abs(to.hz-s.hz)<1e6?s.step:defaultStep(to.mode,to.hz)),
    gain:to.gain??(sameSource?s.gain:sources[to.source].gain),
    notice:next?'Tuned to '+trimHz(to.hz)+' MHz':jobLabel[to.job]+' started'}
}
function evolve(state,{a,v,t=0,time=''}) {
  const s={...state,notice:''}
  const request=to=>{
    if(to.source===undefined&&to.job===s.job&&to.hz===s.hz&&to.mode===s.mode)
      return {...s,page:pageFor(s.job),dialog:null}
    const p=plan(s,to)
    return p.kind==='ready'?applyPlan(s,p.to,t,time):{...s,dialog:p}
  }
  const update=(key,value)=>({...s,[key]:value})
  switch(a) {
    case 'page':return {...s,page:+v,full:false,dialog:null}
    case 'dialog':return update('dialog',{kind:v,target:s.dialog?.kind==='unsupported'?s.dialog.to:undefined})
    case 'close':return update('dialog',null)
    case 'accept':return applyPlan(s,s.dialog.to,t,time)
    case 'source':return request({...(s.dialog?.target??channel(s.hz,s.mode,s.job)),source:+v})
    case 'bookmark':return request(fromStation(s.bank[v]))
    case 'return':return request(back(s))
    case 'adsb':return request(air)
    case 'hunt':return request(sweep)
    case 'tune':return request(channel(+v,s.mode))
    case 'manual':return request(channel(v.hz,v.mode))
    case 'stepBy':return request(channel(s.hz+v*s.step,s.mode))
    case 'mode':return request(channel(s.hz,v))
    case 'toggle':return update(v,!s[v])
    case 'zoom':return update('zoom',clamp(s.zoom+Number(v),0,5))
    case 'mapZoom':return update('mapZoom',clamp(+(s.mapZoom+Number(v)).toFixed(1),1,2))
    case 'freeze':return update('freeze',s.freeze===null?t:null)
    case 'rewind':return {...s,rewind:clamp(+v,0,60),playing:true}
    case 'add':return {...s,dialog:null,bank:[v,...s.bank.filter(p=>p.hz!==v.hz||p.mode!==v.mode)],notice:'Saved to memory'}
    case 'mem':return selected(s)
      ? {...s,bank:s.bank.filter(p=>p!==selected(s)),notice:'Removed from memory'}
      : {...s,bank:[preset(trimHz(s.hz)+' MHz',s.hz,s.mode),...s.bank],notice:'Saved to memory'}
    case 'record':return s.rec===null?{...s,rec:t,notice:'Recording preview started'}:saveAudio(s,Math.max(1,t-s.rec),time)
    case 'clip':return {...saveAudio(s,30,time),rec:s.rec}
    case 'flight':return {...s,flight:+v,mapZoom:1}
    case 'burst':case 'entry':case 'experiment':case 'bw':case 'step':case 'gain':case 'squelch':return update(a,+v)
    case 'volume':return {...s,volume:+v,muted:false}
    case 'threshold':return {...s,threshold:+v,burst:bursts[s.burst].snr>=+v?s.burst:0}
    case 'openBurst':return request(channel(bursts[s.burst].hz,'NFM'))
    case 'openLab':return request(fromStation(projects[s.experiment]))
    case 'pin':{
      const b=bursts[s.burst], f=flights[s.flight]
      return s.page===1 ? logEntry(s,story(f.id,air.hz,air.mode,'Track',f.alt.toLocaleString('en-US')+' ft · '+f.speed+' kt',time))
        : logEntry(s,story('Burst '+pad(b.id+1),b.hz,'NFM','Marker',b.snr+' dB SNR · '+b.period+' s interval',time))
    }
    case 'recall':return s.journal[s.entry].kind==='Track'?{...s,page:1,mapZoom:1,flight:Math.max(0,flights.findIndex(f=>f.id===s.journal[s.entry].name))}:request(fromStation(s.journal[s.entry]))
    default:return state
  }
}
