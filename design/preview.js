const cancelButton=()=>btn('close','','Cancel','','subtle')
const actions=html=>'<div class="actions">'+cancelButton()+html+'</div>'
const modal=(title,body)=>`<div class="section"><h2>${title}</h2>${btn('close','',icon('close',18),'Close')}</div>${body}`
function popup(s) {
  const d=s.dialog
  if(!d)return ''
  switch(d.kind){
    case 'handoff':{
      const to=d.to
      const description=[
        d.differences.includes('recording')?'Finish the current recording and save it to the logbook.':'',
        d.differences.includes('task')?(s.job==='listen'?'Listening will pause.':'This stops '+jobLabel[s.job]+'.'):'',
        d.differences.includes('source')?'Release '+sources[s.source].name+' and switch to '+sources[to.source].name+'.':'',
        d.differences.includes('input path')?'Change the input path to '+route({...s,...to})+'.':'',
        route(to)==='Direct Q'?'HF reception needs a suitable antenna.':'',
        to.job==='adsb'?'An independent flight feed or a second tuner can keep both running.':'',
        to.job==='hunt'?'Watch 433.520–434.320 MHz. Restore the previous frequency when done.':''
      ].join(' ')
      const cli=to.job==='adsb'?'flights start':to.job==='hunt'?'hunt start --center 433920000 --span 800000':'tune '+to.hz+' --mode '+to.mode.toLowerCase()
      return modal('Receiver handoff',`<main><small>${sources[s.source].name} / ${jobLabel[s.job]} · ${trimHz(s.hz)} MHz</small><h3>Switch to ${trimHz(to.hz)} MHz?</h3>
      <p>${description}</p><small>CLI preview · review required</small><div class="mono">bandshift ${cli} --source rx${to.source+1} --plan</div>
      ${actions(btn('accept','',icon('swap',17)+' Switch receiver','','primary'))}</main>`)
    }
    case 'unsupported':return modal('Outside tuning range',`<main><h3>${trimHz(d.to.hz)} MHz unavailable</h3><p>This ${sources[d.source].name} profile covers ${trimHz(sources[d.source].min)} to ${trimHz(sources[d.source].max)} MHz. The active receiver is unchanged.</p>${actions(btn('dialog','sources','View sources','','primary'))}</main>`)
    case 'sources':return modal(d.target?'Select input / '+trimHz(d.target.hz)+' MHz':'Station / input sources',
      sources.map((r,i)=>btn('source',i,`<span><strong>${r.name} · ${r.model}</strong><small>${r.type} / ${r.driver} / ${r.rate/1e6} MS/s</small></span>`+icon(i===s.source?'check':'right'),r.name,'item '+(i===s.source?'selected':''),i===s.source||!available(i,d.target?.hz??s.hz))).join('')+
      '<main><small>Design fixtures only · no hardware connected</small></main>')
    case 'command':return modal('Commands',pages.map((p,i)=>btn('page',i,`<strong>${p}</strong><kbd>${i+1}</kbd>`,'Open '+p,'item')).join('')+
      (s.job==='listen'?btn('dialog','tune','Tune frequency <kbd>F</kbd>','','item'):'')+
      btn('dialog','sources','Select input source '+icon('right',16),'','item')+btn('dialog','shortcuts','Keyboard shortcuts <kbd>?</kbd>','','item')+
      `<main><small>Proposed CLI · this view</small><div class="mono">bandshift ${['status --json','flights watch --ndjson','hunt list --json','lab list','log list --json'][s.page]}</div></main>`)
    case 'shortcuts':return modal('Keyboard shortcuts',[
      ['Change workspace','1 – 5'],['Command menu','Ctrl K'],['Tune frequency','F'],['Tune one step','← →'],['Pause audio','Space'],['Mute','M'],['Freeze display','P'],['Toggle recording','R'],['Close or unexpand','Esc']
    ].map(([label,key])=>`<div class="item">${label} <kbd>${key}</kbd></div>`).join(''))
    default:return modal(d.kind==='memory'?'Add memory':'Tune frequency',`<main><form id="manual">
      ${d.kind==='memory'?'<label><small>Label</small><input name="tag" required maxlength="24" pattern=".*[^ ].*" placeholder="Station name" autofocus></label>':''}
      <label><small>Frequency / MHz</small><input type="number" min="0.000001" max="99999" required step="0.000001" name="freq" value="${trimHz(s.hz)}" ${d.kind==='tune'?'autofocus':''}></label>
      <label><small>Mode</small><select name="mode">${Object.keys(modes).map(m=>`<option${s.mode===m?' selected':''}>${m}</option>`).join('')}</select></label>
      ${actions('<button class="primary" type="submit">'+(d.kind==='memory'?'Save memory':'Tune')+'</button>')}</form></main>`)
  }
}

// All browser capabilities are acquired here. The demo has no transport or persistence.
;(()=>{
  const find=q=>document.querySelector(q),app=find('#console'),dialog=find('dialog'),notice=find('#notice')
  const now=()=>new Date().toISOString().slice(11,19)
  const seconds=()=>performance.now()/1000
  const motion=matchMedia('(prefers-reduced-motion: no-preference)')
  const viewSize=()=>[innerWidth,innerHeight,devicePixelRatio].join('/')
  let s=initial,resizeTimer,toast,paint=null,dial=null,prevFocus=null,size='',lastFrame=-1
  const clock=()=>{
    find('time').textContent=now()
    if(find('#elapsed'))find('#elapsed').textContent=duration(seconds()-s.rec)
  }
  const draw=()=>{
    const scope=find('#spectrum'), audio=find('#audio'), map=find('#sound'),chart=find('#raster'),strip=find('#strip')
    paint=scope?instrument(scope,s):null
    if(paint)paint(Math.floor((s.freeze??seconds())*Math.max(1,scope.clientHeight*.53-36)/25))
    if(audio)soundwave(audio,s)
    if(strip)soundwave(strip,{rewind:0})
    if(map)mapChart(map,s)
    if(chart)burstChart(chart,s)
    size=viewSize()
    clock()
  }
  const render=(old,action)=>{
    const scrolled=['.bank','.list','.entries','.info'].map(q=>[q,find(q)?.scrollTop])
    const samePage=old.page===s.page
    const active=document.activeElement
    const focus=dialog.open?prevFocus:active
    if(s.dialog){
      if(!dialog.open)prevFocus=active
      dialog.innerHTML=popup(s)
      if(!dialog.open)dialog.showModal()
      const first=dialog.querySelector('[autofocus]')
      if(first){first.focus();first.select()}
    }else{
      if(dialog.open)dialog.close()
      if(action!=='close'){
        app.innerHTML=screen(s)
        if(samePage)scrolled.forEach(([q,y])=>{if(y&&find(q))find(q).scrollTop=y})
        if(samePage&&focus?.matches('button,input,select,.dial')){
          const match=[...app.querySelectorAll('button,input,select,.dial')].find(e=>
            focus.dataset.a?e.dataset.a===focus.dataset.a&&e.dataset.v===focus.dataset.v:
            focus.dataset.field?e.dataset.field===focus.dataset.field:e.matches('.dial'))
          if(match)match.focus({preventScroll:true})
        }
        draw()
      }
    }
    clearTimeout(toast)
    notice.textContent=s.notice
    if(s.notice)toast=setTimeout(()=>{notice.textContent=''},1800)
  }
  function dispatch(a,v=''){
    const old=s
    s=evolve(old,{a,v,t:seconds(),time:now()})
    render(old,a)
  }
  const tuneAt=(el,x)=>{
    const {left,size}=scopeLayout(el.clientWidth,el.clientHeight)
    return Math.round((s.hz+(clamp((x-left)/size,0,1)-.5)*scopeSpan(s))/s.step)*s.step
  }
  document.addEventListener('click',e=>{
    const b=e.target.closest('button[data-a]')
    if(b){e.preventDefault();dispatch(b.dataset.a,b.dataset.v);return}
    if(e.target===dialog){
      const r=dialog.getBoundingClientRect()
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dispatch('close')
    }
    if(e.target.id==='spectrum')dispatch('tune',tuneAt(e.target,e.offsetX))
    if(e.target.id==='raster'){
      const hz=433520000+800000*(e.offsetX-58)/(e.target.clientWidth-72)
      const closest=bursts.filter(b=>b.snr>=s.threshold).reduce((a,b)=>Math.abs(b.hz-hz)<Math.abs(a.hz-hz)?b:a)
      dispatch('burst',closest.id)
    }
  })
  dialog.addEventListener('cancel',e=>{e.preventDefault();dispatch('close')})
  dialog.addEventListener('submit',e=>{
    e.preventDefault()
    const data=new FormData(e.target), hz=Math.round(Number(data.get('freq'))*1e6), mode=data.get('mode')
    dispatch(data.has('tag')?'add':'manual',preset(escapeName(data.get('tag')?.trim()||''),hz,mode))
  })
  app.addEventListener('input',e=>{
    const el=e.target
    if(el.type!=='range')return
    el.style.setProperty('--level',100*(el.value-el.min)/((+el.max||el.max==='0'?+el.max:100)-el.min)+'%')
    const label=el.nextElementSibling
    if(label?.tagName==='OUTPUT')label.textContent=el.value+' '+label.textContent.split(' ').at(-1)
  })
  app.addEventListener('change',e=>{
    const f=e.target.dataset.field
    if(f)dispatch(f==='seek'?'rewind':f,f==='seek'?-e.target.value:e.target.value)
  })
  app.addEventListener('wheel',e=>{
    if(e.target.closest('.dial')||e.target.id==='spectrum'){
      e.preventDefault();dispatch('stepBy',-Math.sign(e.deltaY))
    }
  },{passive:false})
  app.addEventListener('pointerdown',e=>{
    if(e.target.closest('.dial')){e.preventDefault();dial={from:e.clientY,hz:s.hz};app.setPointerCapture(e.pointerId)}
  })
  app.addEventListener('pointermove',e=>{
    if(dial&&!s.dialog){
      const to=dial.hz+Math.round((dial.from-e.clientY)/9)*s.step
      if(to!==s.hz)dispatch('tune',to)
    }
    const cross=find('.cursor')
    if(!cross)return
    const el=e.target
    cross.style.display=el.id==='spectrum'?'block':'none'
    if(el.id==='spectrum'){
      cross.style.left=e.offsetX+'px'
      cross.innerHTML='<span style="left:'+(e.offsetX>el.clientWidth-150?-132:8)+'px">'+trimHz(tuneAt(el,e.offsetX))+' MHz</span>'
    }
  })
  app.addEventListener('pointerleave',()=>{if(find('.cursor'))find('.cursor').style.display='none'})
  app.addEventListener('lostpointercapture',()=>{dial=null})
  document.addEventListener('keydown',e=>{
    if(s.dialog)return
    const k=e.key.toLowerCase()
    const run=(a,v)=>{e.preventDefault();dispatch(a,v)}
    if(k==='k'&&(e.ctrlKey||e.metaKey))return run('dialog','command')
    if(e.ctrlKey||e.altKey||e.metaKey||e.target.matches('select,input'))return
    if(k==='?')return run('dialog','shortcuts')
    if(/^[1-5]$/.test(k))return run('page',+k-1)
    if(k==='escape'&&s.full)return run('toggle','full')
    if(s.job!=='listen'||s.page!==0)return
    if(k==='f')run('dialog','tune')
    if(k==='p')run('freeze')
    if(k==='r'&&!e.repeat)run('record')
    if(k==='m')run('toggle','muted')
    if(k===' '&&(!e.target.matches('button')||!e.target.matches(':focus-visible')))run('toggle','playing')
    if(['arrowright','arrowup','arrowleft','arrowdown'].includes(k))run('stepBy',['arrowright','arrowup'].includes(k)?1:-1)
  })
  window.addEventListener('resize',()=>{
    clearTimeout(resizeTimer)
    resizeTimer=setTimeout(()=>{if(viewSize()!==size)draw()},70)
  })
  render(initial,'init')
  document.fonts.ready.then(draw)
  setInterval(clock,500)
  setInterval(()=>{
    if(!paint||!motion.matches||s.dialog||s.freeze!==null||document.hidden)return
    const next=Math.floor(seconds()*Math.max(1,(find('#spectrum').clientHeight*.53-36))/25)
    if(next!==lastFrame){paint(next);lastFrame=next}
  },55)
})()
