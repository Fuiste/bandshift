// Deterministic synthetic signal field. The rasterizer owns its two scratch buffers.
const noise = (x,y=0)=>{
  let h=Math.imul(x,374761393)+Math.imul(y,668265263)|0
  h=Math.imul(h^(h>>>13),1274126177)
  return ((h^(h>>>16))>>>0)/4294967296
}
const bell = x=>Math.exp(-x*x)
const stations = [
  [-.998,.038,22],[-.815,.008,15],[-.800,.062,38],[-.635,.003,25],[-.553,.016,11],[-.471,.002,15],[-.4,.055,15],[-.231,.006,31],[-.180,.004,15],
  [0,.063,51],[.169,.005,19],[.32,.017,12],[.402,.048,30],[.601,.003,21],[.80,.065,41],[.943,.006,13],[1.053,.013,21],[1.129,.004,26]
]
function profile(s,delta) {
  const c=s.hz>=93700000&&s.hz<=96100000?(s.hz-94900000+delta)/1e6:delta/Math.min(1e6,scopeSpan(s)/2.4)
  return stations.reduce((power,[at,rise,amp],i)=>{
    const u=Math.abs(c-at)/(s.mode!=='WFM'&&at===0?Math.max(.004,s.bw/scopeSpan(s)):rise)
    if(u>6)return power
    const broad=rise>.03
    const shape=broad?.48*bell(u*u)+.31*bell(u*.78)+.18*bell(u*4)+.19*bell((u-.42)*9)+.09*bell((u-.75)*12):.25*bell(u*.35)+.9*bell(u)
    const texture=broad?1+.08*Math.sin(365*c+i)+.05*Math.sin(c*931):1
    return Math.max(power,shape*amp*texture)
  },0)
}
const frameCanvas = el=>{
  const rect=el.getBoundingClientRect(),d=Math.min(devicePixelRatio,2)
  if(el.width!==Math.round(rect.width*d)||el.height!==Math.round(rect.height*d)){
    el.width=Math.round(rect.width*d);el.height=Math.round(rect.height*d)
  }
  const ctx=el.getContext('2d')
  ctx.setTransform(d,0,0,d,0,0)
  return [ctx,rect.width,rect.height]
}
function scopeLayout(w,h) {
  const left=50, right=w-5, size=right-left, mid=(left+right)/2, top=Math.round(h*.47), base=top+36
  return {left,right,size,mid,top,base}
}
const colorRamp=stops=>Array.from({length:256},(_,n)=>{
  const d=n*(stops.length-1)/256,i=Math.floor(d)
  return stops[i].map((v,j)=>Math.round(v+(stops[i+1][j]-v)*(d-i)))
})
const cold=colorRamp([[10,16,24],[17,28,39],[28,44,60],[45,67,85],[78,106,126],[122,149,164],[172,188,192],[225,221,207],[253,244,214]])
const warm=colorRamp([[40,29,29],[73,39,27],[115,48,22],[178,61,16],[235,74,16],[255,106,30],[255,154,66],[255,203,129],[255,234,200]])
function raster(width,height,power,pass) {
  const buf=document.createElement('canvas')
  const w=buf.width=width,h=buf.height=height
  const c=buf.getContext('2d'),img=c.createImageData(w,h)
  const row=(n,y)=>{
    const fade=Math.sin(n*.17)*.04+.89
    const shift=Math.round(3*Math.sin(n*.27)+1.8*Math.cos(n*.11))
    for(let x=0;x<w;x++) {
      const i=(y*w+x)*4, signal=power[x]
      const drift=.18*(noise(x+shift,n>>3)-.5)+.135*Math.sin(x*.13+n*.32)*Math.cos(n*.07)
      const activity=fade+drift+.12*Math.sin(x*.21+n*.21)+.34*(noise((x>>2)+shift,n>>1)-.5)+.19*(noise(x,n)-.5)
      const amp=signal*activity+14*(noise(x+135,n)-.5)+4*(noise(x>>1,n)-.5)+6+3*noise(x+45)
      const lut=pass[x]?warm:cold
      const px=lut[clamp(Math.round(amp*4.8),0,255)]
      img.data[i]=px[0];img.data[i+1]=px[1];img.data[i+2]=px[2];img.data[i+3]=255
    }
  }
  let last=null
  return n=>{
    if(n===last)return buf
    const lines=last===null||n<last?h:Math.min(h,n-last)
    if(lines<h)img.data.copyWithin(lines*w*4,0,(h-lines)*w*4)
    for(let y=0;y<lines;y++)row(n-y,y)
    c.putImageData(img,0,0);last=n
    return buf
  }
}
const line=(c,x,y,X,Y,color,size=1)=>{
  c.beginPath();c.lineWidth=size;c.strokeStyle=color;c.moveTo(x,y);c.lineTo(X,Y);c.stroke()
}
const orange='#ff642b', ivory='#eeeadd', steel='#9eb0bc'
function instrument(el,s) {
  const [c,w,h]=frameCanvas(el)
  const {left,right,size,mid,top,base}=scopeLayout(w,h)
  const span=scopeSpan(s),band=Math.min(size,Math.max(2,s.bw/span*size))
  const bins=Math.floor(size*1.45), height=Math.ceil(h-base)
  const power=Float32Array.from({length:bins},(_,i)=>profile(s,(i/bins-.5)*span))
  const pass=Uint8Array.from(power,(_,i)=>Math.abs(i/bins-.5)<band/(2*size))
  const stripe=raster(bins,Math.max(1,height),power,pass)
  const yFor=db=>top*(1-((db+100)/86))
  const ticks=w<820||span<120000?8:12
  const precision=[1,2,3,4,5,6].find(k=>Math.abs((span/ticks/1e6)*10**k-Math.round((span/ticks/1e6)*10**k))<1e-6)||5
  const digits=Math.min(5,Math.max(precision,s.hz%100000===0?1:s.hz%10000===0?2:3))
  const fill=c.createLinearGradient(0,0,0,top)
  fill.addColorStop(0,'#8ba4b899');fill.addColorStop(1,'#627c9040')
  const positions=Array.from({length:ticks+1},(_,i)=>Math.round(left+size*i/ticks)+.5)
  const px=i=>left+i/bins*size
  return tick=>{
    c.fillStyle='#10171e';c.fillRect(0,0,w,h)
    c.font='11px Code';c.textBaseline='middle'
    c.strokeStyle='#33414c';c.lineWidth=1
    c.textAlign='right';c.fillStyle=steel
    for(let db=-20;db>=-100;db-=20) {
      const y=Math.min(top-1,Math.round(yFor(db))+.5)
      line(c,left,y,right,y,'#2c3943')
      if(db!==-100)c.fillText('−'+Math.abs(db),left-10,y)
    }
    c.fillText('dBFS',left-10,top-10)
    positions.forEach(x=>line(c,x,0,x,top,'#2b3740'))
    const bandLeft=mid-band/2
    c.fillStyle='#ff612420';c.fillRect(bandLeft,0,band,top)
    const signal=(i,peak)=>-88+power[i]*(1+.06*Math.sin(i*.09+tick*.23))+
      (noise(i,peak?0:tick)-.5)*(9+power[i]*.135)+(noise(i>>2,peak?2:tick>>2)-.5)*4+(peak?6:0)+1.4*Math.sin(i*.024)+1.1*Math.cos(i*.057)
    const trace=(peak,color,paint)=>{
      c.beginPath()
      for(let i=0;i<bins;i++)c.lineTo(px(i),yFor(signal(i,peak)))
      c.strokeStyle=color;c.lineWidth=peak?1:1.25;c.stroke()
      if(paint){c.lineTo(right,top);c.lineTo(left,top);c.closePath();c.fillStyle=paint;c.fill()}
    }
    if(s.peak)trace(true,'#ff8b4f99')
    trace(false,'#dae1df',fill)
    c.save();c.beginPath();c.rect(bandLeft,0,band,top);c.clip();trace(false,orange,'#ff62253b');c.restore()
    c.fillStyle='#202b35';c.fillRect(0,top,w,36)
    c.textAlign='center';c.fillStyle='#c0cdd4'
    for(let i=0;i<ticks*10+1;i++){
      const x=Math.round(left+i/10*size/ticks)+.5
      line(c,x,top,x,top+(i%10?i%5?4:7:10),i%10?'#52606b':'#a7b4bb')
      if(i%10===0&&i!==ticks*10){
        c.fillStyle=i===ticks*5?orange:'#c6d1d7'
        const pos=i===0?Math.max(x,40):x
        c.fillText(fmt(s.hz+span*(i/10/ticks-.5),digits),pos,top+22)
      }
    }
    c.drawImage(stripe(tick),left,base,size,height)
    for(let i=0;i<5;i++){
      const y=base+Math.round(i*height/5)+.5
      c.textAlign='right';c.fillStyle=steel
      c.fillText(i?'−'+i*5+'s':'now',left-10,y+(i?0:10))
      line(c,left-5,y,left,y,'#8194a0')
      if(i)line(c,left,y,right,y,'#8ba7b320')
    }
    for(const x of [bandLeft,mid+band/2]){
      line(c,x,0,x,top,'#fa69399c');line(c,x,base,x,h,'#fa693988')
    }
    line(c,mid,0,mid,top,orange,1.5);line(c,mid,base,mid,h,'#ff7b4280')
    c.fillStyle=orange;c.beginPath();c.moveTo(mid-6,24);c.lineTo(mid,30);c.lineTo(mid+6,24);c.fill()
    c.font='bold 12px Code'
    const label=fmt(s.hz,s.hz%1000?6:3), tag=c.measureText(label).width+22
    c.fillRect(mid-tag/2,0,tag,24);c.fillStyle='#151b20';c.textAlign='center';c.fillText(label,mid,12)
    c.fillStyle='#9eb0bc';c.font='10px Code';c.fillText('MHz',right-17,top+22)
  }
}
function soundwave(el,s) {
  const [c,w,h]=frameCanvas(el),head=Math.floor((1-s.rewind/60)*(w-1))
  c.clearRect(0,0,w,h)
  for(let x=0;x<w;x+=3) {
    const y=h*(.095+.25*noise(x)+.13*noise(x>>3))*(.69+.26*Math.sin(x*.09)+.24*Math.cos(x*.13))
    c.fillStyle=x<head?'#a6b9c5':'#475764'
    c.fillRect(x,h/2-y,1.5,y*2)
  }
  c.fillStyle=orange;c.fillRect(head-1,0,2,h)
}
