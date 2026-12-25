/**
 * The built-in kitchen screen a browser gets from the shop computer (any phone, tablet or computer on the shop network).
 * It follows the same page rules as the server: no inline script or style, no external files, and server data goes in with
 * textContent, never as HTML. The screen keeps showing the last board it had when the connection drops, says so, and reconnects by itself.
 */
const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Kitchen</title><link rel="stylesheet" href="/station.css"></head>
<body><header><h1 id="title">Kitchen</h1><span id="net" role="status"></span><button id="repair" class="quiet" hidden>Pair again</button></header>
<main>
<section id="pair" hidden>
  <p>Type the code shown on the shop computer (Settings, Stations).</p>
  <form id="pairForm"><label>Code <input id="code" inputmode="numeric" autocomplete="off" placeholder="123-456-789" required></label><button>Connect</button></form>
  <p id="msg" role="alert"></p>
</section>
<section id="board" hidden><p id="empty" hidden>Nothing to make right now.</p><div id="tickets"></div><details id="recentbox"><summary>Recently served</summary><div id="recent"></div></details></section>
</main><script src="/station.js"></script></body></html>`;

const css = `body{margin:0;font:18px/1.35 system-ui,sans-serif;background:#16181a;color:#f2f2ee}
header{display:flex;gap:1rem;align-items:center;padding:10px 16px;background:#0e0f10}h1{font-size:1.2rem;margin:0;flex:1}
#net{font-size:.9rem;color:#9c9}#net.bad{color:#f5b041}
main{padding:12px}input,button{font:inherit;padding:.6rem .9rem;border-radius:8px;border:1px solid #555;background:#2a2d30;color:inherit}
button{cursor:pointer}button.quiet{background:none}label{display:block;margin:.6rem 0}
#tickets{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:12px}
button.item{margin-left:8px;padding:2px 8px;font-size:.8em}li.ready{opacity:.65}.t.served{border-color:#777}.t{background:#23272a;border-radius:10px;padding:10px 12px;border-top:6px solid #4a90d9}.t.preparing{border-color:#e0a030}.t.ready{border-color:#46b06a}
.t h2{margin:0 0 .3rem;font-size:1.1rem;display:flex;justify-content:space-between}.age{font-weight:400;color:#bbb;font-size:.95rem}.age.late{color:#f08080}
.t ul{margin:.2rem 0 .6rem;padding-left:1.1rem}.t li{margin:.15rem 0}.sub{display:block;color:#bbb;font-size:.9rem}.rm{color:#f08080}
.t button{width:100%;font-weight:600}#msg{color:#f5b041}`;

const js = `(function(){
"use strict";
var $=function(id){return document.getElementById(id)};
var KEY="tillbase.station";
var session=null,board=null,recent=null,cursor=-1,skew=0,stream=null,timer=null,live=false;
function store(v){try{if(v===null)localStorage.removeItem(KEY);else localStorage.setItem(KEY,v)}catch(e){}}
function stored(){try{return localStorage.getItem(KEY)}catch(e){return null}}
function api(op,body,auth){
  var h={"Content-Type":"application/json"};if(auth&&session)h.Authorization="Bearer "+session;
  return fetch("/api/station/"+op,{method:"POST",headers:h,body:JSON.stringify(body||{}),cache:"no-store"}).then(function(r){return r.json().then(function(j){j.status=r.status;return j})});
}
function show(id,on){$(id).hidden=!on}
function net(ok,text){var n=$("net");n.textContent=text||"";n.className=ok?"":"bad"}
function pairing(msg){session=null;show("board",false);show("pair",true);show("repair",false);$("msg").textContent=msg||""}
function el(tag,cls,text){var e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e}
var NEXT={"new":["preparing","Start"],preparing:["ready","Ready"],ready:["served","Served"]};
function age(t){var m=Math.max(0,Math.floor((Date.now()+skew-Date.parse(t.sentAt))/60000));return m}
function render(){
  if(!board)return;
  var box=$("tickets");box.textContent="";
  board.tickets.forEach(function(t){
    var c=el("div","t "+t.status),h=el("h2");
    h.appendChild(el("span","","#"+t.token+" "+(t.type==="dine_in"?(t.tableLabel||"Dine-in"):t.type==="takeaway"?"Takeaway":"Delivery")));
    var a=age(t);h.appendChild(el("span","age"+(a>=15?" late":""),a+" min"));c.appendChild(h);
    var ul=el("ul");
    t.items.forEach(function(i){
      var li=el("li",i.status,i.qty+" x "+i.name+(i.variant?" ("+i.variant+")":""));
      var ni=NEXT[i.status];
      if(ni&&t.items.length>1){var ib=el("button","item",ni[1]);ib.onclick=function(){ib.disabled=true;act("itemStatus",{orderId:t.orderId,itemIds:[i.id],status:ni[0]},ib)};li.appendChild(ib)}
      i.options.forEach(function(o){li.appendChild(el("span","sub"+(o.mode==="remove"?" rm":""),(o.mode==="remove"?"- ":"+ ")+o.name))});
      i.modifiers.forEach(function(m){li.appendChild(el("span","sub","+ "+m))});
      i.components.forEach(function(k){li.appendChild(el("span","sub",k.slot+": "+k.name))});
      if(i.note)li.appendChild(el("span","sub","Note: "+i.note));
      ul.appendChild(li)});
    c.appendChild(ul);
    if(t.note)c.appendChild(el("p","sub","Order note: "+t.note));
    var n=NEXT[t.status];
    if(n){var b=el("button","",n[1]);b.onclick=function(){b.disabled=true;act(n[0]==="served"?"bump":"setStatus",n[0]==="served"?{orderId:t.orderId}:{orderId:t.orderId,status:n[0]},b)};c.appendChild(b)}
    box.appendChild(c)});
  show("empty",board.tickets.length===0);
}
function act(op,body,b){api(op,body,true).then(function(r){if(r.ok)refresh();else{b.disabled=false;if(!handle(r))net(false,r.message||"Not updating")}}).catch(function(){b.disabled=false;net(false,"Not updating")})}
function renderRecent(){
  var box=$("recent");box.textContent="";
  (recent?recent.tickets:[]).forEach(function(t){
    var c=el("div","t served"),h=el("h2");h.appendChild(el("span","","#"+t.token+" "+(t.tableLabel||"")));c.appendChild(h);
    c.appendChild(el("p","sub",t.items.map(function(i){return i.qty+" x "+i.name}).join(", ")));
    var b=el("button","","Recall");b.onclick=function(){b.disabled=true;act("recall",{orderId:t.orderId},b)};c.appendChild(b);box.appendChild(c)});
  show("recentbox",recent&&recent.tickets.length>0)}
function handle(r){
  if(r.code==="UNAUTHORIZED"){connect();return true}
  if(r.code==="RATE_LIMITED"){net(false,"Too many tries. Waiting");return true}
  if(r.code==="DISABLED"){net(false,"Stations are switched off on the shop computer");return true}
  if(r.code==="FORBIDDEN"){pairing("This screen is not a kitchen or bar screen.");return true}
  return false}
function refresh(){
  return api("board",{},true).then(function(r){
    if(!r.ok){handle(r);return}
    board=r.data;cursor=board.cursor;skew=Date.parse(board.serverTime)-Date.now();net(true,"Live");render();
    return api("recent",{},true).then(function(q){if(q.ok){recent=q.data;renderRecent()}})
  }).catch(function(){net(false,"Not updating: cannot reach the shop computer")})}
function poll(){
  clearTimeout(timer);
  timer=setTimeout(function(){
    if(!session)return;
    api("changes",{since:cursor},true).then(function(r){
      if(r.ok){net(true,live?"Live":"Live (checking every few seconds)");if(r.data.changed)return refresh();render()}else handle(r)
    }).catch(function(){net(false,"Not updating: cannot reach the shop computer")}).then(poll)},3000)}
function listen(){
  if(!window.ReadableStream||!session)return;
  var ctl=new AbortController();stream=ctl;
  fetch("/api/station/events",{headers:{Authorization:"Bearer "+session},signal:ctl.signal,cache:"no-store"}).then(function(r){
    if(!r.ok||!r.body){live=false;return}
    live=true;var rd=r.body.getReader(),dec=new TextDecoder(),buf="";
    (function pump(){return rd.read().then(function(x){
      if(x.done){live=false;return}
      buf+=dec.decode(x.value,{stream:true});var parts=buf.split("\\n\\n");buf=parts.pop();
      parts.forEach(function(p){var m=/^data: (.*)$/m.exec(p);if(m&&/^event: cursor/m.test(p)){try{var d=JSON.parse(m[1]);if(d.cursor!==cursor)refresh()}catch(e){}}});
      return pump()})})().catch(function(){live=false}).then(function(){if(stream===ctl&&session)setTimeout(listen,3000)})
  }).catch(function(){live=false;if(stream===ctl&&session)setTimeout(listen,5000)})}
function connect(){
  var tok=stored();if(!tok){pairing();return}
  api("connect",{token:tok}).then(function(r){
    if(r.ok){session=r.data.session;$("title").textContent=r.data.station.name;show("pair",false);show("board",true);show("repair",true);refresh();poll();if(stream)stream.abort();listen()}
    else if(r.code==="UNAUTHORIZED"||r.code==="PAIRING_INVALID"){store(null);pairing("This screen was removed. Pair it again.")}
    else if(!handle(r))pairing(r.message)
  }).catch(function(){net(false,"Cannot reach the shop computer. Trying again");setTimeout(connect,5000)})}
$("pairForm").onsubmit=function(e){e.preventDefault();$("msg").textContent="";
  api("pair",{code:$("code").value}).then(function(r){if(r.ok){store(r.data.token);connect()}else $("msg").textContent=r.message||"That code did not work"}).catch(function(){$("msg").textContent="Cannot reach the shop computer"})};
$("repair").onclick=function(){if(stream)stream.abort();store(null);pairing()};
setInterval(render,30000);
connect();
})();`;

export const stationPage: Record<string, { type: string; body: string }> = {
  "/index.html": { type: "text/html; charset=utf-8", body: html },
  "/station.css": { type: "text/css; charset=utf-8", body: css },
  "/station.js": { type: "text/javascript; charset=utf-8", body: js },
};
