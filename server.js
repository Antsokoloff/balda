/* Балда — сервер лобби (REST API). Node.js без зависимостей.
   Запуск: node server.js  → порт 3000 (переменная PORT).
   Рядом в папке должен лежать index.html — сервер его раздаёт.
   API: /api/hello /api/heartbeat /api/poll /api/invite /api/accept
        /api/decline /api/room /api/mail */
'use strict';
const http=require('http'), fs=require('fs'), path=require('path'), crypto=require('crypto');
const PORT=process.env.PORT||3000;
const ONLINE_MS=15000;
const WORDS=['ВЕТКА','СЕВЕР','ЗАВОД','ПОЕЗД','ВЕСНА','ЗЕМЛЯ','ГОРОД','СЛОВО','ВЕТЕР','ВЕНИК','ЗАБОР','СТОЛБ','ВЕРБА','ЗАПАХ','ПОЛЕТ','УДАЧА','ОГОНЬ','МОРЯК','ЛОДКА','ПЕСНЯ','ТРОПА','ДОСКА','КНИГА','СТЕНА','ТЕАТР','ВЕДРО','ПОТОК','МЕТЛА','НАРОД','ПИЛОТ','РЕЛЬС','ШКОЛА','ЛИМОН','ОЗЕРО','ПАРТА','СУДНО'].filter(w=>w.length===5);

const players={};   // id -> {id,name,prov,w,l,token,lastSeen,state,gid,invites:[]}
const games={};     // gid -> {gid,a,b,word,over}
const mailq={};     // id -> [{name,txt,ts}]
const events={};    // id -> [события]

const now=()=>Date.now();
const online=p=>p&&(now()-p.lastSeen)<ONLINE_MS;
function push(id,ev){ (events[id]=events[id]||[]).push(ev); }
/* самопочинка: если у игрока состояние «в партии», но живой игры нет — освобождаем */
function busy(id){
  const p=players[id]; if(!p) return false;
  if(p.state!=='game') return false;
  const g=p.gid?games[p.gid]:null;
  if(!g||g.over){ p.state='lobby'; p.gid=null; return false; }
  return true;
}
function prune(){
  const t=now();
  for(const id in players){ const p=players[id];
    if(t-p.lastSeen>ONLINE_MS*2){ delete players[id]; for(const gid in games){ const g=games[gid]; if(g.a===id||g.b===id) delete games[gid]; } }
  }
  for(const gid in games){ const g=games[gid];
    if(!online(players[g.a])&&!online(players[g.b])) delete games[gid];
  }
}
setInterval(prune,5000);

function readBody(req,cb){ let d='';
  req.on('data',c=>{ d+=c; if(d.length>200000) req.destroy(); });
  req.on('end',()=>{ try{ cb(JSON.parse(d||'{}')); }catch(e){ cb({}); } });
}
function json(res,o){ res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(o)); }
function fail(res,code,o){ res.writeHead(code,{'Content-Type':'application/json; charset=utf-8'}); res.end(JSON.stringify(o||{err:true})); }

http.createServer((req,res)=>{
  const u=(req.url||'').split('?')[0];
  res.setHeader('Access-Control-Allow-Origin','*');
  res.setHeader('Access-Control-Allow-Methods','POST, GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers','Content-Type, Authorization');
  if(req.method==='OPTIONS'){ res.writeHead(204); res.end(); return; }

  if(req.method==='GET'){ /* статика: index.html рядом с server.js */
    let f=u==='/'?'index.html':u.replace(/^\/+/,'');
    f=path.normalize(f);
    if(f.startsWith('..')||path.isAbsolute(f)){ fail(res,403); return; }
    fs.readFile(path.join(__dirname,f),(e,d)=>{
      if(e){ fail(res,404,{err:'notfound'}); return; }
      const ct=f.endsWith('.html')?'text/html; charset=utf-8':(f.endsWith('.js')?'text/javascript; charset=utf-8':'application/octet-stream');
      res.writeHead(200,{'Content-Type':ct}); res.end(d);
    });
    return;
  }
  if(!u.startsWith('/api/')){ fail(res,404,{err:'notfound'}); return; }
  readBody(req,(b)=>{
    const act=u.slice(5);
    prune();
    /* токен из заголовка Authorization: Bearer <token> */
    let tok=null;
    const ah=req.headers['authorization']||'';
    if(ah.startsWith('Bearer ')) tok=ah.slice(7);
    const p=tok?Object.values(players).find(q=>q.token===tok):null;

    if(act==='hello'){
      const id=String(b.id||'').slice(0,64), name=String(b.name||'Гость').slice(0,20), prov=String(b.prov||'guest').slice(0,8);
      if(!id){ fail(res,400,{err:'noid'}); return; }
      let q=players[id];
      if(!q) q=players[id]={id,name,prov,w:0,l:0,lastSeen:now(),state:'lobby',gid:null,invites:[]};
      q.name=name; q.prov=prov; q.lastSeen=now();
      const token=crypto.randomBytes(16).toString('hex');
      q.token=token;
      json(res,{ok:true,token,profile:{id:q.id,name:q.name,prov:q.prov,w:q.w,l:q.l}});
      return;
    }
    if(!p){ fail(res,401,{err:'auth'}); return; }
    p.lastSeen=now();
    if(act==='heartbeat'){ json(res,{ok:true}); return; }
    if(act==='poll'){
      const list=[];
      for(const id in players){ const q=players[id];
        if(q.id!==p.id&&online(q)) list.push({id:q.id,name:q.name,prov:q.prov,w:q.w,l:q.l,state:busy(q.id)?'game':'lobby'});
      }
      const ev=events[p.id]||[]; delete events[p.id];
      const mq=mailq[p.id]||[];
      if(mq.length){ mq.forEach(m=>ev.push({t:'mail',name:m.name,txt:m.txt})); mailq[p.id]=[]; }
      json(res,{ok:true,players:list,events:ev});
      return;
    }
    if(act==='invite'){
      const t=players[String(b.to||'')];
      if(!t||!online(t)){ json(res,{err:'offline'}); return; }
      if(t.id===p.id){ json(res,{err:'self'}); return; }
      if(busy(t.id)){ json(res,{err:'busy'}); return; }
      const iid='i'+crypto.randomBytes(8).toString('hex');
      (t.invites=t.invites||[]).push({iid,from:p.id,name:p.name,ts:now()});
      push(t.id,{t:'invite',iid,from:p.id,name:p.name});
      json(res,{ok:true});
      return;
    }
    if(act==='accept'){
      const inv=(p.invites||[]).find(i=>i.iid===String(b.iid||''));
      if(!inv){ json(res,{err:'noinv'}); return; }
      p.invites=p.invites.filter(i=>i.iid!==inv.iid);
      const from=players[inv.from];
      if(!from||!online(from)){ json(res,{err:'offline'}); return; }
      if(busy(from.id)){ json(res,{err:'busy'}); return; }
      const gid='g'+crypto.randomBytes(8).toString('hex');
      const word=WORDS[Math.floor(Math.random()*WORDS.length)];
      const firstSeat=Math.random()<.5?0:1;
      games[gid]={gid,a:p.id,b:from.id,word,over:false};
      p.state='game'; p.gid=gid; from.state='game'; from.gid=gid;
      push(from.id,{t:'start',gid,word,first:firstSeat===1,peerId:p.id,peerName:p.name});
      json(res,{ok:true,gid,word,first:firstSeat===0});
      return;
    }
    if(act==='decline'){
      const inv=(p.invites||[]).find(i=>i.iid===String(b.iid||''));
      if(!inv){ json(res,{err:'noinv'}); return; }
      p.invites=p.invites.filter(i=>i.iid!==inv.iid);
      push(inv.from,{t:'decline',by:p.name});
      json(res,{ok:true});
      return;
    }
    if(act==='room'){
      const g=(b.gid&&games[b.gid])||null;
      if(!g){ json(res,{err:'nogame'}); return; }
      const peerId=(g.a===p.id)?g.b:(g.b===p.id?g.a:null);
      if(!peerId){ json(res,{err:'nogame'}); return; }
      const sub=b.sub;
      if(sub==='chat'){ push(peerId,{t:'chat',from:p.id,name:p.name,txt:String(b.txt||'').slice(0,200)}); json(res,{ok:true}); return; }
      if(sub==='move'){ push(peerId,{t:'move',gid:g.gid,w:String(b.w||'').slice(0,16),by:p.id}); json(res,{ok:true}); return; }
      if(sub==='pass'){ push(peerId,{t:'pass',gid:g.gid,by:p.id}); json(res,{ok:true}); return; }
      if(sub==='surr'){ g.over=true; push(peerId,{t:'surr',gid:g.gid,by:p.id}); json(res,{ok:true}); return; }
      if(sub==='bye'){
        g.over=true;
        push(peerId,{t:'bye',gid:g.gid,by:p.id});
        const a=players[g.a],c=players[g.b];
        if(a){a.state='lobby';a.gid=null;} if(c){c.state='lobby';c.gid=null;}
        delete games[g.gid];
        json(res,{ok:true});
        return;
      }
      json(res,{err:'act'});
      return;
    }
    if(act==='mail'){
      const t=Object.values(players).find(q=>q.name===String(b.to||''));
      if(!t){ json(res,{err:'noname'}); return; }
      if(online(t)){ push(t.id,{t:'mail',from:p.id,name:p.name,txt:String(b.txt||'').slice(0,200)}); json(res,{ok:true}); }
      else { (mailq[t.id]=mailq[t.id]||[]).push({name:p.name,txt:String(b.txt||'').slice(0,200),ts:now()}); json(res,{err:'offline'}); }
      return;
    }
    fail(res,404,{err:'act'});
  });
}).listen(PORT,()=>console.log('Балда-сервер: http://localhost:'+PORT));
