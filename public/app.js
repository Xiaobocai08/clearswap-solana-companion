const $=id=>document.getElementById(id);
const el=(tag,cls,content)=>{
  const node=document.createElement(tag);
  if(cls) node.className=cls;
  if(content!==undefined) node.textContent=content;
  return node;
};
function icon(name,cls='') {
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  if(cls) svg.setAttribute('class',cls);
  svg.setAttribute('aria-hidden','true');use.setAttribute('href','#glyph-'+name);svg.append(use);return svg;
}
function coin(t) {
  const style=t?.launch ? 'launch' : (t?.symbol || '').toLowerCase();
  const node=el('span','coin '+style);
  node.setAttribute('aria-hidden','true');
  if(style==='sol') node.append(el('i','sol-mark'));
  else node.textContent=({usdc:'$',jup:'≋',ray:'R',jto:'J',bonk:'B',wif:'W',launch:'✦'})[style] || '◇';
  return node;
}
let tokens=[],offline=false,mode='check',marketSeq=0,paySeq=0,lastQuote=null,lastSafety=null,initialStamp=null;
const money=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2}).format(n).replace(/\.00$/,'');
const timeLabel=t=>new Date(t).toISOString().replace('T',' ').slice(0,19)+' UTC';
const addressPattern=/^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const report=(id,message='')=>{const node=$(id);node.textContent=message;node.hidden=!message;};
async function api(path,params,method='GET') {
  const response=await fetch(path+(method==='GET' && params ? '?'+new URLSearchParams(params) : ''),method==='POST' ?
    {method,headers:{'Content-Type':'application/json'},body:JSON.stringify(params)} : {});
  const data=await response.json();
  if(!response.ok) throw new Error(data.message || 'This request could not be completed.');
  return data;
}
function setBadge(id,p) {
  const node=$(id);node.className='source-badge '+p.mode;node.textContent=p.mode==='live' ? 'Live data' : 'Verified snapshot';
  node.title=(p.reason ? p.reason+' · ' : '')+timeLabel(p.asOf);
}
function footer(p) {
  document.querySelector('.data-dot').classList.toggle('saved',p?.mode==='snapshot');
  $('time').textContent=p ? (p.mode==='live' ? 'Live reading' : 'Verified snapshot')+' · '+timeLabel(p.asOf)+(p.reason ? ' · '+p.reason : '') : '';
}
function showResult(r) {
  lastSafety=r;
  $('verdict-card').hidden=false;$('hero').className='verdict-hero '+r.level;
  $('verdict-context').textContent=r.symbol+' / '+money(r.amountUsd)+' swap';
  $('verdict').textContent=r.verdict;$('summary').textContent=r.summary;
  $('seal-icon').setAttribute('href','#glyph-'+(r.level==='green' ? 'shield' : 'warning'));
  setBadge('verdict-source',r.provenance);
  if(mode==='check') footer(r.provenance);
  const symbols={exit:'depth',authority:'lock',age:'clock',pressure:'pressure',activity:'activity'};
  const nodes=r.checks.map(c=>{
    const detail=el('details','check'),head=el('summary'),badge=el('span','value '+c.level,c.value),tile=el('span','check-icon');
    tile.append(icon(symbols[c.id]));
    head.title='Why this matters';head.append(tile,el('span','check-title',c.title),badge,icon('chevron','chev'));
    const text=el('div','detail'),why=el('p');why.append(el('strong','', 'Why this matters. '),document.createTextNode(c.why));
    text.append(el('p','',c.detail),why);detail.append(head,text);return detail;
  });
  $('checks').replaceChildren(...nodes);
}
function pickStyle() {
  const t=tokens.find(t=>t.mint===$('mint').value.trim());
  $('selected-name').textContent=t?.name || 'Custom token';
  const node=coin(t);node.id='selected-coin';$('selected-coin').replaceWith(node);
  for(const b of $('tokens').children) b.setAttribute('aria-pressed',String(b.dataset.mint===t?.mint));
  for(const b of $('amounts').children) b.setAttribute('aria-pressed',String(Number(b.dataset.amount)===Number($('amount').value)));
}
function invalidCheck() {
  marketSeq++;lastSafety=null;$('verdict-card').hidden=true;report('check-error');pickStyle();$('check-button').disabled=false;
}
async function runCheck(force=false) {
  const mint=$('mint').value.trim(),amountUsd=$('amount').value.trim();
  const seq=++marketSeq;
  if(!addressPattern.test(mint) || !/^\d+(\.\d{1,2})?$/.test(amountUsd) || !(Number(amountUsd)>0)) {
    invalidCheck();report('check-error','Enter a Solana mint address and a positive USD amount.');return;
  }
  report('check-error');$('check-button').disabled=true;
  const args={mint,amountUsd};
  const render=r=>{if(seq===marketSeq) showResult(r);};
  try {
    if(!force && tokens.some(t=>t.mint===mint)) {
      render(await api('/api/check',{...args,view:'saved'}));
      if(offline) return;
    }
    render(await api('/api/check',{...args,...(force ? {refresh:'1'} : {})}));
  } catch(error) {
    if(seq===marketSeq) {lastSafety=null;$('verdict-card').hidden=true;report('check-error',error.message);}
  } finally {if(seq===marketSeq) $('check-button').disabled=false;}
}
function buildControls() {
  for(const t of tokens) {
    const b=el('button');b.type='button';b.dataset.mint=t.mint;b.title=(t.launch ? 'New pool · ' : '')+t.name;
    b.setAttribute('aria-label',(t.launch ? 'New pool ' : '')+t.symbol);b.append(coin(t),el('span','',t.symbol));
    if(t.launch) b.append(el('small','launch-label','New'));
    b.addEventListener('click',()=>{$('mint').value=t.mint;invalidCheck();runCheck();});$('tokens').append(b);
    const opt=el('option','',t.symbol+' · '+t.name+(t.launch ? ' (new pool)' : ''));opt.value=t.mint;$('pay-token').append(opt);
  }
  const opt=el('option','','Other token by mint…');opt.value='custom';$('pay-token').append(opt);
  for(const value of [50,250,1000,5000]) {
    const b=el('button','',money(value));b.type='button';b.dataset.amount=String(value);
    b.addEventListener('click',()=>{$('amount').value=String(value);invalidCheck();runCheck();});$('amounts').append(b);
  }
}
function selectMode(next,updateUrl=true) {
  mode=next;
  const pay=next==='pay';
  $('safety').hidden=pay;$('payment').hidden=!pay;
  $('nav-check').setAttribute('aria-pressed',String(!pay));$('nav-pay').setAttribute('aria-pressed',String(pay));
  $('title').replaceChildren(document.createTextNode(pay ? 'Pay with any token' : 'Check before you swap'),el('span','','.'));
  $('subtitle').textContent=pay ? 'Price it in your currency. Let your shopper choose how to pay.' : 'See what a Solana token means for your money in five simple checks.';
  if(updateUrl && location.pathname!==(pay ? '/pay' : '/')) history.pushState(null,'',pay ? '/pay' : '/');
  footer((pay ? lastQuote : lastSafety)?.provenance || initialStamp);
}
function clearQuote() {
  paySeq++;lastQuote=null;$('receipt-content').hidden=true;$('empty-pay').hidden=false;
  $('pay-tools').hidden=true;$('qr').removeAttribute('src');$('open-wallet').removeAttribute('href');
  $('pay-source').textContent='Solana Pay';$('pay-source').className='source-badge';
  $('create-button').disabled=false;report('pay-error');$('copy-status').textContent='';
  if(mode==='pay') footer(initialStamp);
}
function showQuote(r) {
  lastQuote=r;$('empty-pay').hidden=true;$('receipt-content').hidden=false;
  $('receipt-item').textContent=r.invoice.item;$('quantity').textContent=r.quantity+' '+r.symbol;
  $('fiat-line').textContent=new Intl.NumberFormat('en-US',{style:'currency',currency:r.invoice.currency.toUpperCase()}).format(r.invoice.amount)+
    ' · 1 '+r.symbol+' ≈ '+new Intl.NumberFormat('en-US',{maximumSignificantDigits:6}).format(Number(r.rate))+' '+r.invoice.currency.toUpperCase();
  $('fiat-line').title=r.rateSource+' · '+r.rate+' '+r.invoice.currency.toUpperCase()+' per '+r.symbol;
  setBadge('pay-source',r.provenance);if(mode==='pay') footer(r.provenance);
  $('payment-safety').className='payment-safety '+r.safety.level;
  $('pill').textContent=r.blocked ? 'Payment blocked · high risk' : r.status==='warning' ? 'Use caution · review token' : 'Liquidity check passed';
  $('pill-detail').textContent=r.safety.summary+' '+r.safety.checks[0].detail;
  $('pay-tools').hidden=r.blocked;
  if(!r.blocked) {
    $('qr').src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(r.qrSvg);
    $('open-wallet').href=r.payUrl;
  }
  $('share-note').textContent=r.blocked ? 'Choose another payment token or a smaller amount.' :
    (r.provenance.mode==='snapshot' ? 'Saved rates · review the amount in your wallet. ' : '')+
    (r.publicBlink ? '' : 'Blink sharing is local until an HTTPS app origin is configured.');
}
function invoiceInput() {
  return {item:$('item').value.trim(),recipient:$('recipient').value.trim(),amount:$('price').value.trim(),currency:$('currency').value.toLowerCase(),
    mint:$('pay-token').value==='custom' ? $('pay-mint').value.trim() : $('pay-token').value};
}
async function runPay(force=false) {
  if(!$('pay-form').reportValidity()) return;
  const input=invoiceInput();
  if(!addressPattern.test(input.recipient) || !addressPattern.test(input.mint)) {
    clearQuote();report('pay-error','Enter a valid Solana wallet and payment mint.');return;
  }
  const seq=++paySeq;report('pay-error');$('create-button').disabled=true;
  try {
    if (!force && tokens.some(t=>t.mint===input.mint)) {
      const saved=await api('/api/checkout?view=saved',input,'POST');
      if(seq!==paySeq) return;
      showQuote(saved);
      if(offline) return;
    }
    const current=await api('/api/checkout'+(force ? '?refresh=1' : ''),input,'POST');
    if(seq===paySeq) showQuote(current);
  } catch(error) {
    if(seq===paySeq) {clearQuote();report('pay-error',error.message);}
  } finally {if(seq===paySeq) $('create-button').disabled=false;}
}
function readShared() {
  const shared=/^\/pay\/([\w-]+)$/.exec(location.pathname);
  selectMode(location.pathname==='/pay' || shared ? 'pay' : 'check',false);
  if(mode!=='pay' || (!location.search && !shared)) return;
  const p=new URLSearchParams(shared ? atob(shared[1].replaceAll('-','+').replaceAll('_','/')) : location.search);
  for(const [param,id] of [['item','item'],['recipient','recipient'],['amount','price']]) $(id).value=p.get(param) || '';
  $('currency').value=(p.get('currency') || 'USD').toUpperCase();
  const mint=p.get('mint') || tokens[0].mint;
  $('pay-token').value=tokens.some(t=>t.mint===mint) ? mint : 'custom';
  $('pay-mint').value=mint;$('pay-mint').hidden=$('pay-token').value!=='custom';runPay();
}
async function copy(field) {
  const link=lastQuote?.[field];if(!link) return;
  try {
    await navigator.clipboard.writeText(link);
    $('copy-status').textContent=field==='payUrl' ? 'Solana Pay link copied.' : lastQuote.publicBlink ? 'Blink URL copied.' : 'Local checkout URL copied.';
  } catch {const fieldNode=el('input','field');fieldNode.readOnly=true;fieldNode.value=link;$('copy-status').replaceChildren(fieldNode);fieldNode.select();}
}
async function init() {
  const data=await api('/api/bootstrap');tokens=data.tokens;offline=data.offline;initialStamp=data.check.provenance;
  buildControls();$('mint').value=data.check.mint;pickStyle();showResult(data.check);
  $('nav-check').onclick=()=>selectMode('check');$('nav-pay').onclick=()=>selectMode('pay');
  $('edit-mint').onclick=()=>{$('mint').focus();$('mint').select();};
  $('mint').addEventListener('focus',()=>{$('mint').select();});
  $('mint').oninput=invalidCheck;$('amount').oninput=invalidCheck;
  $('check-form').onsubmit=e=>{e.preventDefault();runCheck(true);};
  $('pay-form').addEventListener('input',clearQuote);
  $('pay-form').addEventListener('change',e=>{
    if(!['pay-token','currency'].includes(e.target.id)) return;
    if(e.target===$('pay-token')) {$('pay-mint').hidden=e.target.value!=='custom';$('pay-mint').required=!$('pay-mint').hidden;}
    clearQuote();
    if($('pay-form').checkValidity()) runPay();
  });
  $('pay-form').onsubmit=e=>{e.preventDefault();runPay();};
  $('copy-pay').onclick=()=>copy('payUrl');$('copy-blink').onclick=()=>copy('blinkUrl');
  $('refresh').onclick=async()=>{
    const b=$('refresh');b.disabled=true;
    try{if(mode==='check') await runCheck(true);else await runPay(true);}finally{b.disabled=false;}
  };
  window.addEventListener('popstate',readShared);
  readShared();
  if(!offline && mode==='check') runCheck();
}
init().catch(error=>{report('check-error',error.message);$('time').textContent='Unable to read the market snapshot.';});
