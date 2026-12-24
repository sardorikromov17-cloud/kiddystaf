// Ishxona har doim yangi versiyani internetdan oladi (eski ilovaning keshi aralashmasin)
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(clients.claim()));
self.addEventListener('fetch',e=>{if(e.request.method=='GET'&&new URL(e.request.url).origin==location.origin)e.respondWith(fetch(e.request,{cache:'no-cache'}))});
