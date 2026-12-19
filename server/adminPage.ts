/**
 * /admin dashboard: a static page (no data inside, served with no-store + a strict CSP). It asks
 * for the admin token, keeps it in sessionStorage (this tab only) and calls /api/admin/* with a
 * Bearer header. Every value from the server is written with textContent (no HTML injection).
 */
import { DAMAGE_WEAPONS, HOST_KEYS, HOST_KEY_NAMES, TUNING_LIMITS } from '../src/tuning';

const CONST = JSON.stringify({ weapons: DAMAGE_WEAPONS, keys: HOST_KEYS, names: HOST_KEY_NAMES, limits: TUNING_LIMITS });
export const ADMIN_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'";

export const ADMIN_HTML = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Greybox admin</title>
<style>
body{margin:0;font:14px system-ui,sans-serif;background:#14171c;color:#e6e9ee}
main{max-width:980px;margin:0 auto;padding:18px}
h1{font-size:18px;letter-spacing:2px;color:#ffd24a}h2{font-size:14px;color:#ffd24a;margin:22px 0 8px}
#warn{display:none;background:#7a4b00;padding:8px 12px;margin-bottom:12px;border:1px solid #ffd24a}
#err{color:#ff8a7a;min-height:18px}.tiles{display:flex;flex-wrap:wrap;gap:8px}
.tile{background:#1f242b;border:1px solid #333a44;padding:8px 12px;min-width:120px}.tile b{display:block;font-size:20px}
.bar{height:6px;background:#333a44;margin-top:4px}.bar i{display:block;height:100%;background:#ffd24a}
table{width:100%;border-collapse:collapse}td,th{padding:5px 6px;border-top:1px solid #2a2f37;text-align:left}
input,button{font:inherit;background:#262b33;color:#e6e9ee;border:1px solid #3c4450;padding:4px 8px}
button{cursor:pointer}button:hover{border-color:#ffd24a}.row{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:6px 0}
input[type=number]{width:70px}h2 small{color:#9aa3ad;font-weight:400}label{white-space:nowrap}
</style></head><body><main>
<h1>GREYBOX // SERVER ADMIN</h1>
<div id="warn"></div><div id="err"></div>
<div class="tiles" id="tiles"></div>
<h2>ROOMS</h2>
<table><thead><tr><th>Code</th><th>Access</th><th>Map</th><th>Mode</th><th>Players</th><th>Smoke Ø</th><th></th></tr></thead><tbody id="rooms"></tbody></table>
<h2>CAPS</h2>
<div class="row">Public rooms <input id="cRooms" type="number" min="0" max="100">
Total players <input id="cPlayers" type="number" min="0" max="120">
Bandwidth MB <input id="cMb" type="number" min="1"><button id="saveCaps">SAVE CAPS</button></div>
<h2>SMOKE</h2>
<div class="row">Default for new rooms, diameter (4–12 m) <input id="smDef" type="number" min="4" max="12" step="0.2"><button id="saveSmoke">SET DEFAULT</button></div>
<h2>SERVER TUNING <small>(every room now + new rooms; % of normal)</small></h2>
<div class="row" id="dmg"></div>
<div class="row">Recoil randomness % <input id="tRr" type="number" min="0" max="100" step="5">
Move speed % <input id="tMs" type="number" min="70" max="130" step="5">
Move inaccuracy % <input id="tMsp" type="number" min="50" max="300" step="5">
<label><input id="tBh" type="checkbox"> Bunny hop</label><button id="saveTune">APPLY TUNING</button></div>
<h2>HOST PERMISSIONS <small>(ticked = room hosts may change it)</small></h2>
<div class="row" id="perms"></div><div class="row"><button id="savePerms">SAVE PERMISSIONS</button></div>
<h2>BROADCAST BANNER</h2>
<div class="row"><input id="notice" maxlength="200" style="flex:1" placeholder="Message shown to every player"><button id="send">SEND</button><button id="clear">CLEAR</button></div>
<h2>MAINTENANCE</h2>
<div class="row"><span id="mState"></span><button id="mToggle"></button><button id="logout">FORGET TOKEN</button></div>
</main><script>
const KEY='greybox-admin-token';const $=(id)=>document.getElementById(id);let last=null;const K=${CONST};
for(const w of K.weapons){const l=document.createElement('label');const i=document.createElement('input');i.type='number';i.id='d_'+w;
  i.min=String(K.limits.damage[0]*100);i.max=String(K.limits.damage[1]*100);i.step='5';l.append(w.toUpperCase()+' ',i,' %');$('dmg').append(l);}
for(const k of K.keys){const l=document.createElement('label');const i=document.createElement('input');i.type='checkbox';i.id='h_'+k;l.append(i,' '+K.names[k]);$('perms').append(l);}
async function api(path,body){
  const t=sessionStorage.getItem(KEY)||'';
  const r=await fetch('/api/admin/'+path,{method:body?'POST':'GET',headers:Object.assign({'Content-Type':'application/json'},t?{Authorization:'Bearer '+t}:{}),body:body?JSON.stringify(body):undefined});
  const j=await r.json().catch(()=>({error:'bad response'}));
  if(r.status===401){const n=prompt('Admin token:');if(n){sessionStorage.setItem(KEY,n);return api(path,body);}throw new Error(j.error||'unauthorized');}
  if(!r.ok)throw new Error(j.error||('HTTP '+r.status));
  return j;
}
function tile(label,value,pct){const d=document.createElement('div');d.className='tile';const b=document.createElement('b');b.textContent=value;d.append(b,label);
  if(pct!==undefined){const bar=document.createElement('div');bar.className='bar';const i=document.createElement('i');i.style.width=Math.min(100,pct)+'%';bar.append(i);d.append(bar);}return d;}
function cell(tr,text){const td=document.createElement('td');td.textContent=String(text);tr.append(td);return td;}
function fmt(s){const h=Math.floor(s/3600),m=Math.floor(s%3600/60);return h+'h '+m+'m';}
function render(t,warning){
  last=t;$('warn').style.display=warning?'block':'none';$('warn').textContent=warning||'';$('err').textContent='';
  $('tiles').replaceChildren(tile('uptime',fmt(t.uptimeS)),tile('players / cap',t.totalPlayers+' / '+t.caps.maxTotalPlayers),
    tile('public rooms / cap',t.publicRooms+' / '+t.caps.maxPublicRooms),tile('rooms (all)',t.rooms.length),
    tile('MB sent (HTTP '+t.mbSent.http.toFixed(1)+' · WS '+t.mbSent.ws.toFixed(1)+')',t.mbSent.total.toFixed(1)+' MB'),
    tile('of bandwidth cap ('+t.caps.bandwidthCapMB+' MB)',t.capUsedPct+'%',t.capUsedPct));
  const body=$('rooms');body.replaceChildren();
  for(const r of t.rooms){const tr=document.createElement('tr');cell(tr,r.code);cell(tr,r.public?'public':'private');cell(tr,r.map);
    cell(tr,r.mode+(r.inProgress?' (live)':''));cell(tr,r.players);const sm=cell(tr,'');const inp=document.createElement('input');
    inp.type='number';inp.min='4';inp.max='12';inp.step='0.2';inp.value=r.smokeDiameter;const set=document.createElement('button');set.textContent='SET';
    set.onclick=()=>act('smoke',{code:r.code,radius:Number(inp.value)/2});sm.append(inp,' m ',set);
    const x=cell(tr,'');const b=document.createElement('button');b.textContent='FORCE CLOSE';
    b.onclick=()=>{if(confirm('Close room '+r.code+' and disconnect its players?'))act('close',{code:r.code});};x.append(b);body.append(tr);}
  if(!t.rooms.length){const tr=document.createElement('tr');cell(tr,'No rooms open.').colSpan=7;body.append(tr);}
  if(document.activeElement.tagName!=='INPUT'){$('cRooms').value=t.caps.maxPublicRooms;$('cPlayers').value=t.caps.maxTotalPlayers;
    $('cMb').value=t.caps.bandwidthCapMB;$('smDef').value=t.defaultSmokeDiameter;}
  if(document.activeElement.tagName!=='INPUT'){const u=t.tuning;for(const w of K.weapons)$('d_'+w).value=Math.round(u.damage[w]*100);
    $('tRr').value=Math.round(u.recoilRandom*100);$('tMs').value=Math.round(u.moveSpeed*100);$('tMsp').value=Math.round(u.moveSpread*100);
    $('tBh').checked=u.bhop;for(const k of K.keys)$('h_'+k).checked=t.hostAllow[k];}
  $('mState').textContent=t.maintenance?'Maintenance ON — joins blocked.':'Maintenance off.';
  $('mToggle').textContent=t.maintenance?'END MAINTENANCE':'START MAINTENANCE (DRAIN)';
}
async function refresh(){try{const j=await api('telemetry');render(j,j.warning);}catch(e){$('err').textContent=e.message;}}
async function act(path,body){try{const j=await api(path,body);render(j.telemetry,j.warning);}catch(e){$('err').textContent=e.message;}}
$('saveCaps').onclick=()=>act('caps',{maxPublicRooms:Number($('cRooms').value),maxTotalPlayers:Number($('cPlayers').value),bandwidthCapMB:Number($('cMb').value)});
$('saveTune').onclick=()=>{const damage={};for(const w of K.weapons)damage[w]=Number($('d_'+w).value)/100;
  act('tuning',{damage,recoilRandom:Number($('tRr').value)/100,moveSpeed:Number($('tMs').value)/100,moveSpread:Number($('tMsp').value)/100,bhop:$('tBh').checked});};
$('savePerms').onclick=()=>{const allow={};for(const k of K.keys)allow[k]=$('h_'+k).checked;act('hostperms',{allow});};
$('saveSmoke').onclick=()=>act('smoke',{radius:Number($('smDef').value)/2});
$('send').onclick=()=>act('notice',{text:$('notice').value});$('clear').onclick=()=>{$('notice').value='';act('notice',{text:''});};
$('mToggle').onclick=()=>{const on=!(last&&last.maintenance);if(!on||confirm('Block all joins and close rooms with no live match?'))act('maintenance',{on});};
$('logout').onclick=()=>{sessionStorage.removeItem(KEY);location.reload();};
refresh();setInterval(refresh,5000);
</script></body></html>`;
