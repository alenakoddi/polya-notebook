const CACHE='polya-v1';
const CORE=['/index.html','/style.css','/app.js'];
self.addEventListener('install',e=>e.waitUntil(caches.open(CACHE).then(c=>c.addAll(CORE)).then(()=>self.skipWaiting())));
self.addEventListener('activate',e=>e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k.startsWith('polya-')&&k!==CACHE).map(k=>caches.delete(k)))).then(()=>self.clients.claim())));
self.addEventListener('fetch',e=>{
  const r=e.request, u=new URL(r.url);
  if(r.method!=='GET'||u.origin!==location.origin||u.pathname.startsWith('/api/'))return;
  if(r.mode==='navigate'&&(u.pathname==='/'||/^\/n\/[a-f0-9]{32}\/?$/.test(u.pathname))) {
    e.respondWith(fetch(r).catch(()=>caches.match('/index.html')));return;
  }
  if(CORE.includes(u.pathname))e.respondWith(caches.match(u.pathname).then(hit=>hit||fetch(r)));
});
