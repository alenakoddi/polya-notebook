'use strict';
const $ = s => document.querySelector(s);
const uid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), x=>x.toString(16).padStart(2,'0')).join('');
const fresh = () => '/n/'+uid();
const match = location.pathname.match(/^\/n\/([a-f0-9]{32})\/?$/);
if (!match) location.replace(fresh());
else main(match[1]);

function main(book) {
  const canvas=$('#canvas'), ctx=canvas.getContext('2d'), studio=$('#studio');
  const scratch=document.createElement('canvas'), layer=scratch.getContext('2d');
  const W=700,H=910, status=$('#status');
  const names={pen:'Перо',marker:'Маркер',eraser:'Ластик',undo:'Отменить',redo:'Повторить'};
  const choices=Object.keys(names), defaults={shown:choices, penOnly:false,color:'#233931',width:4};
  let pref={...defaults}, tool='pen', page=1, db, cursor=0, active=null, editing=null, frame=0;
  let loading=true, syncing=false, again=false, storageOK=true, retryLocal=new Map(), redo=[];
  const ops=new Map(), pages=new Map(), deleted=new Set(), pending=new Map();
  $('#expand').href=location.href;
  $('#newbook').onclick=()=>window.open(fresh(),'_blank','noopener');

  function openDB() {
    return new Promise((resolve,reject)=>{
      const req=indexedDB.open('polya-'+book,1);
      req.onupgradeneeded=()=>{
        req.result.createObjectStore('ops',{keyPath:'id'});
        req.result.createObjectStore('pending',{keyPath:'id'});
        req.result.createObjectStore('meta');
      };
      req.onsuccess=()=>resolve(req.result);
      req.onerror=()=>reject(req.error);
    });
  }
  function write(stores, fn){
    return new Promise((resolve,reject)=>{
      if (!db) return reject(Error('IndexedDB unavailable'));
      const tx=db.transaction(stores,'readwrite');
      tx.oncomplete=()=>resolve(); tx.onabort=()=>reject(tx.error||Error('Transaction aborted'));
      fn(tx);
    });
  }
  function read(store,key){
    return new Promise((resolve,reject)=>{
      const source=db.transaction(store).objectStore(store);
      const req=key===undefined?source.getAll():source.get(key);
      req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error);
    });
  }
  function setStatus(msg){status.textContent=msg;}
  function showStatus(msg){setStatus((!storageOK||retryLocal.size?'Локальное сохранение недоступно · ':'')+msg);}
  function putPref(){if(db)write(['meta'],tx=>tx.objectStore('meta').put(pref,'pref')).catch(()=>{storageOK=false;showStatus('настройки не сохранены');});}
  function useOp(op){
    if(ops.has(op.id)) return;
    ops.set(op.id,op);
    if(op.kind==='delete')deleted.add(op.target);
    else {if(!pages.has(op.page))pages.set(op.page,[]); pages.get(op.page).push(op);}
  }
  function visible(){return (pages.get(page)||[]).filter(o=>!deleted.has(o.id)).sort((a,b)=>(a.time||0)-(b.time||0)||a.id.localeCompare(b.id));}
  function saveLocal(op){
    useOp(op); pending.set(op.id,op); retryLocal.set(op.id,op); draw();
    showStatus('Есть изменения');
    persist(op).then(()=>sync());
  }
  async function persist(op){
    try{
      await write(['pending','ops'],tx=>{tx.objectStore('pending').put(op);tx.objectStore('ops').put(op);});
      retryLocal.delete(op.id);
    }catch{showStatus('изменения пока в памяти');}
  }
  async function sync(){
    if(loading) return;
    if(syncing){again=true;return;}
    syncing=true; let ok=false;
    try{
      if(!navigator.onLine)throw Error('offline');
      // Collect edits from other open tabs of this same notebook as well.
      if(db) for(const op of await read('pending')) pending.set(op.id,op);
      let more;
      do {
        const batch=[...pending.values()].slice(0,24), endpoint='/api/'+book+'?after='+cursor;
        const ctl=new AbortController(), timeout=setTimeout(()=>ctl.abort(),12000);
        let data;
        try{
          const r=await fetch(endpoint,batch.length?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(batch),signal:ctl.signal}:{signal:ctl.signal});
          if(!r.ok)throw Error('sync '+r.status);
          data=await r.json();
        }finally{clearTimeout(timeout);}
        if(db){
          try{
            await write(['ops','pending','meta'],tx=>{
              const saved=tx.objectStore('ops'), queue=tx.objectStore('pending');
              for(const op of [...batch,...data.ops]) saved.put(op);
              for(const op of batch)queue.delete(op.id);
              tx.objectStore('meta').put(data.after,'cursor');
            });
          }catch{storageOK=false;}
        }
        for(const op of [...batch,...data.ops])useOp(op);
        for(const op of batch){pending.delete(op.id);retryLocal.delete(op.id);}
        cursor=data.after; more=data.more;
        if(data.ops.length||batch.length)draw();
      }while(more||pending.size);
      ok=true; showStatus('Синхронизировано');
    }catch{
      for(const op of retryLocal.values())await persist(op);
      showStatus(navigator.onLine?'Без связи с сервером':'Офлайн');
    }finally{syncing=false; const rerun=again;again=false;if(ok&&rerun)setTimeout(sync,60);}
  }
  function go(n,animate=true){
    if(!Number.isSafeInteger(n)||n<1)n=page;
    if(active)finish();
    const changed=page!==n;page=n;
    if(changed)redo=[];
    $('#page').value=page;$('#folio').textContent=String(page).padStart(2,'0');
    $('#prev').disabled=page===1;$('#next').disabled=page===Number.MAX_SAFE_INTEGER;
    if(db&&!loading)write(['meta'],tx=>tx.objectStore('meta').put(page,'page')).catch(()=>{storageOK=false;showStatus('номер листа не сохранён');});
    if(animate&&changed){$('#sheet').classList.remove('turn');void $('#sheet').offsetWidth;$('#sheet').classList.add('turn');}
    draw();
  }
  $('#prev').onclick=()=>go(page-1);$('#next').onclick=()=>go(page+1);
  $('#jump').onsubmit=e=>{e.preventDefault();go($('#page').valueAsNumber);$('#page').blur();};
  $('#page').onchange=()=>go($('#page').valueAsNumber);
  $('#full').onclick=async()=>{
    if(document.fullscreenElement===studio){await document.exitFullscreen();return;}
    if(studio.classList.contains('is-expanded')){studio.classList.remove('is-expanded');$('#full').setAttribute('aria-pressed','false');return;}
    try{await studio.requestFullscreen();}
    catch{studio.classList.add('is-expanded');$('#full').setAttribute('aria-pressed','true');}
  };
  document.addEventListener('fullscreenchange',()=>$('#full').setAttribute('aria-pressed',String(document.fullscreenElement===studio)));
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&studio.classList.contains('is-expanded'))$('#full').click();
    if(e.target.closest?.('input,button,summary,a')||e.altKey||e.metaKey||e.ctrlKey)return;
    if(e.key==='ArrowLeft')go(page-1);if(e.key==='ArrowRight')go(page+1);
  });
  function del(target){saveLocal({id:uid(),kind:'delete',target});}
  function undo(){const own=visible().filter(s=>s.author===author);const last=own.at(-1);if(last){redo.push(last);del(last.id);}}
  function repeat(){const last=redo.pop();if(last)saveLocal({...last,id:uid(),time:Date.now()});}
  let author=uid();
  function bar(){
    $('#tools').replaceChildren(); $('#custom').replaceChildren();
    for(const k of choices){
      const label=document.createElement('label'), box=document.createElement('input');
      box.type='checkbox';box.checked=pref.shown.includes(k);
      box.onchange=()=>{
        const shown=choices.filter(x=>x===k?box.checked:pref.shown.includes(x));
        if(!shown.some(x=>['pen','marker','eraser'].includes(x))){box.checked=true;return;}
        pref.shown=shown;if(!shown.includes(tool))tool=shown.find(x=>['pen','marker','eraser'].includes(x));
        putPref();bar();
      };
      label.append(box,names[k]);$('#custom').append(label);
      if(!box.checked)continue;
      const b=document.createElement('button');b.textContent=names[k];
      if(['pen','marker','eraser'].includes(k))b.setAttribute('aria-pressed',String(tool===k));
      b.onclick=()=>{
        if(k==='undo')undo();else if(k==='redo')repeat();else{
          tool=k;for(const item of $('#tools').querySelectorAll('[aria-pressed]'))item.setAttribute('aria-pressed',String(item===b));
        }
      };$('#tools').append(b);
    }
    $('#penOnly').checked=pref.penOnly;studio.classList.toggle('pen-only',pref.penOnly);
    $('#color').value=pref.color;$('#width').value=pref.width;
  }
  $('#penOnly').onchange=e=>{pref.penOnly=e.target.checked;studio.classList.toggle('pen-only',pref.penOnly);putPref();};
  $('#color').oninput=e=>{pref.color=e.target.value;};$('#color').onchange=putPref;
  $('#width').oninput=e=>{pref.width=Number(e.target.value);};$('#width').onchange=putPref;
  $('#backup').onclick=()=>{
    const url=URL.createObjectURL(new Blob([JSON.stringify({version:1,page,ops:[...ops.values()]},null,2)],{type:'application/json'}));
    const a=document.createElement('a');a.href=url;a.download='polya-backup.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
  };
  function ink(c,s){
    const p=s.points;c.fillStyle=s.color;c.strokeStyle=s.color;c.lineCap='round';c.lineJoin='round';
    const w=pt=>s.width*(s.marker?1:(.28+.95*pt[2]));
    c.beginPath();c.arc(p[0][0],p[0][1],w(p[0])/2,0,2*Math.PI);c.fill();
    for(let i=1;i<p.length;i++){c.lineWidth=(w(p[i-1])+w(p[i]))/2;c.beginPath();c.moveTo(p[i-1][0],p[i-1][1]);c.lineTo(p[i][0],p[i][1]);c.stroke();}
  }
  function draw(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const r=canvas.getBoundingClientRect(), scale=Math.min(3,devicePixelRatio||1);
      const cw=Math.max(1,Math.round(r.width*scale)), ch=Math.max(1,Math.round(r.height*scale));
      if(canvas.width!==cw||canvas.height!==ch){canvas.width=scratch.width=cw;canvas.height=scratch.height=ch;}
      if(scratch.width!==cw||scratch.height!==ch){scratch.width=cw;scratch.height=ch;}
      ctx.setTransform(cw/W,0,0,ch/H,0,0);ctx.clearRect(0,0,W,H);
      const strokes=visible();if(editing)strokes.push(editing);
      for(const s of strokes){
        if(!s.marker){ink(ctx,s);continue;}
        layer.setTransform(cw/W,0,0,ch/H,0,0);layer.clearRect(0,0,W,H);ink(layer,s);
        ctx.globalAlpha=.27;ctx.drawImage(scratch,0,0,W,H);ctx.globalAlpha=1;
      }
    });
  }
  new ResizeObserver(draw).observe(canvas);
  const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
  function point(e){const r=canvas.getBoundingClientRect();return [Math.round(clamp((e.clientX-r.left)*W/r.width,0,W)*10)/10,Math.round(clamp((e.clientY-r.top)*H/r.height,0,H)*10)/10,e.pointerType==='pen'?Math.round(clamp(e.pressure||.5,.1,1)*100)/100:.5];}
  function hit(p,a,b,r){
    const x=b[0]-a[0],y=b[1]-a[1], length=x*x+y*y;
    const t=length?clamp(((p[0]-a[0])*x+(p[1]-a[1])*y)/length,0,1):0;
    return (p[0]-a[0]-t*x)**2+(p[1]-a[1]-t*y)**2<=r*r;
  }
  function erase(p){const strokes=visible();for(let i=strokes.length-1;i>=0;i--){const s=strokes[i];if(s.points.some((a,j)=>hit(p,a,s.points[j+1]||a,Math.max(10,pref.width)+s.width*.62))){redo=[];del(s.id);break;}}}
  canvas.onpointerdown=e=>{
    if(loading||active!==null||e.button!==0||(pref.penOnly&&e.pointerType!=='pen'))return;
    e.preventDefault();active=e.pointerId;canvas.setPointerCapture(active);const p=point(e);
    if(tool==='eraser'){erase(p);return;}
    editing={id:uid(),kind:'stroke',author,time:Date.now(),page,color:pref.color,width:tool==='marker'?Math.min(35,Math.max(12,pref.width*3)):pref.width,marker:tool==='marker',points:[p]};draw();
  };
  canvas.onpointermove=e=>{
    if(active!==e.pointerId)return;
    const events=e.getCoalescedEvents?.();
    for(const event of events?.length?events:[e]){
      const p=point(event);
      if(!editing){erase(p);continue;}
      if(editing.points.length>=6000){const last=editing.points.at(-1);saveLocal(editing);editing={...editing,id:uid(),time:Date.now(),points:[last]};}
      editing.points.push(p);
    }draw();
  };
  function finish(){
    const id=active;active=null;
    if(id!==null&&canvas.hasPointerCapture(id))canvas.releasePointerCapture(id);
    if(editing){const op=editing;editing=null;redo=[];saveLocal(op);}
  }
  canvas.onpointerup=canvas.onpointercancel=canvas.onlostpointercapture=e=>{if(e.pointerId===active)finish();};
  window.addEventListener('online',sync);window.addEventListener('offline',()=>showStatus('Офлайн'));
  window.addEventListener('pageshow',sync);document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync();});
  setInterval(sync,10000);
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
  (async()=>{
    try{
      db=await openDB();
      const [local,queue,c,savedPage,settings,savedAuthor]=await Promise.all([read('ops'),read('pending'),read('meta','cursor'),read('meta','page'),read('meta','pref'),read('meta','author')]);
      local.forEach(useOp);queue.forEach(op=>pending.set(op.id,op));cursor=c||0;
      page=savedPage||1;pref={...defaults,...settings};
      if(!pref.shown.includes(tool))tool=pref.shown.find(x=>['pen','marker','eraser'].includes(x))||'pen';
      if(savedAuthor)author=savedAuthor;else await write(['meta'],tx=>tx.objectStore('meta').put(author,'author'));
    } catch {storageOK=false;}
    loading=false;bar();go(page,false);showStatus('Подключение…');sync();
  })();
}
