import {test,before,after} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {CATALOG,FIATS,SOL,USDC,GT,RPC,TOKEN_PROGRAM,address,encode58} from '../src/catalog.mjs';
import {openStore,provenance} from '../src/store.mjs';
import {assess} from '../src/safety.mjs';
import {readInvoice,payUri,quote} from '../src/checkout.mjs';
import {makeServer} from '../src/server.mjs';
import {unpackMint,sides} from '../src/providers.mjs';
import {tickPrice} from '../src/curves.mjs';
import {qrMatrix,qrSvg} from '../src/qr.mjs';
import {pubkey,associatedAccount} from '../src/transactions.mjs';

const store=await openStore({offline:true});
const {snapshot}=store;
const exampleWallet='mvines9iiHiQTysrwkJjGf2gb9Ex9jXJX8ns3qwf2kN';
const payer=snapshot.markets[SOL].trades.response.data[0].attributes.tx_from_address;
const hash=snapshot.referenceBlockhash.response.result.value.blockhash;
const invoice={item:'Café & oat + pastry',recipient:exampleWallet,currency:'eur',amount:'6.50',mint:USDC};
let server,root;
before(async()=>{
  server=makeServer({store,publicOrigin:'https://checkout.example.org',blockhash:async()=>hash});
  server.listen(0,'127.0.0.1');await once(server,'listening');root='http://127.0.0.1:'+server.address().port;
});
after(async()=>{server.close();await once(server,'close');});
const check=async(mint,amount='250')=>{
  const m=await store.market(mint);
  return assess(mint,amount,m.data,provenance(m));
};
const api=(path,q)=>fetch(root+path+(q ? '?'+new URLSearchParams(q) : ''));
const post=(path,body)=>fetch(root+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const dateValid=d=>assert.equal(new Date(d).toISOString(),d);
function unpackTx(base64) {
  const b=Buffer.from(base64,'base64');let i=0;
  function len() {let n=0,shift=0,v;do{v=b[i++];n+=(v&127)*2**shift;shift+=7;}while(v&128);return n;}
  const take=n=>{const t=b.subarray(i,i+n);i+=n;return t;};
  const signatures=Array.from({length:len()},()=>take(64));
  const header=[...take(3)];
  const keys=Array.from({length:len()},()=>encode58(take(32)));
  const blockhash=encode58(take(32));
  const instructions=Array.from({length:len()},()=>{
    const program=keys[b[i++]];const accounts=[...take(len())].map(index=>keys[index]);return {program,accounts,data:take(len())};
  });
  assert.equal(i,b.length);return {signatures,header,keys,blockhash,instructions};
}
test('snapshot contains timestamped provider evidence for every mint and six fiat rates',()=>{
  dateValid(snapshot.capturedAt);
  assert.equal(snapshot.launches.length,2);assert.equal(Object.keys(snapshot.markets).length,9);
  assert.match(snapshot.prices.url,/^https:\/\/api\.coingecko\.com\/api\/v3\/simple\/price\?/);
  assert.match(snapshot.discovery.url,/\/solana\/new_pools/);
  for(const mint of snapshot.launches) assert.ok(snapshot.discovery.response.data.some(p=>sides(p).includes(mint)));
  for(const t of CATALOG) for(const fiat of FIATS) assert.ok(Number(snapshot.prices.response[t.coinId][fiat])>0);
  for(const [mint,m] of Object.entries(snapshot.markets)) {
    assert.equal(m.authority.url,RPC);assert.equal(m.authority.request.method,'getAccountInfo');
    assert.deepEqual(m.authority.request.params,[mint,{encoding:'jsonParsed',commitment:'confirmed'}]);
    assert.equal(m.token.response.data.attributes.address,mint);assert.ok(m.trades.response.data.length>0);
    for(const record of Object.values(m).filter(v=>v?.url)) {
      dateValid(record.capturedAt);assert.ok(record.url===RPC || record.url.startsWith(GT+'/'));
    }
  }
});
test('deep SOL pool with both revoked authorities passes all five checks',async()=>{
  const c=await check(SOL);assert.equal(c.verdict,'Safe to swap');assert.deepEqual(c.checks.map(x=>x.level),Array(5).fill('green'));
  assert.equal(c.authority.mintAuthority,null);assert.equal(c.authority.freezeAuthority,null);
  assert.equal(c.impact.method,'onchain-constant-product');assert.ok(c.pool.depthUsd>1e6);
});
test('USDC is amber and displays both actual on-chain issuer authorities',async()=>{
  const c=await check(USDC),chain=unpackMint(snapshot.markets[USDC].authority);
  assert.equal(c.verdict,'Use caution');assert.equal(c.checks[1].level,'amber');
  assert.equal(address(c.authority.freezeAuthority),chain.freezeAuthority);assert.equal(address(c.authority.mintAuthority),chain.mintAuthority);
});
test('both live-discovered young pools are red and report age at the evidence timestamp',async()=>{
  for(const mint of snapshot.launches) {
    const c=await check(mint);
    assert.equal(c.verdict,'High risk — think twice');assert.equal(c.checks[2].level,'red');
    const expected=(Date.parse(snapshot.markets[mint].pools.capturedAt)-Date.parse(c.pool.createdAt))/3600000;
    assert.equal(c.pool.ageHours,expected);assert.ok(expected>=0 && expected<24);assert.ok(c.pool.depthUsd<25000);
    assert.equal(c.impact.method,'onchain-bonding-curve');
  }
});
test('the quoted token side determines buy and sell counts and 24h turnover',async()=>{
  const c=await check(USDC),p=snapshot.markets[USDC].classic.response.data;
  assert.equal(sides(p)[1],USDC);assert.equal(c.pool.sells24h,p.attributes.transactions.h24.buys);
  assert.equal(c.pool.buys24h,p.attributes.transactions.h24.sells);
  assert.equal(c.pool.turnover,Number(p.attributes.volume_usd.h24)/Number(p.attributes.reserve_in_usd));
});
test('all catalogued and newly discovered routes compute price impact from chain state at $250',async()=>{
  for(const t of store.list) {
    const c=await check(t.mint);assert.match(c.impact.method,/^onchain-/);assert.ok(c.impact.slot>0);
    assert.ok(c.impact.lossUsd>=0 && c.impact.percent>=0 && c.impact.percent<=100);
  }
});
test('larger orders move prices further in constant-product, concentrated and launch curves',async()=>{
  for(const mint of [SOL,CATALOG.find(t=>t.symbol==='JTO').mint,snapshot.launches.at(-1)]) {
    let last=-1;
    for(const amount of ['50','250','1000','5000']) {
      const c=await check(mint,amount);assert.ok(c.impact.percent>last);last=c.impact.percent;
    }
  }
});
test('Raydium output obeys integer reserve invariant and separate rounded pool fee',async()=>{
  const c=await check(SOL),rec=snapshot.markets[SOL].vaults;
  const [state,...accounts]=rec.response.result.value.map(v=>Buffer.from(v.data[0],'base64'));
  const index=encode58(state.subarray(400,432))===c.impact.inputMint ? 0 : 1;
  const reserve=i=>accounts[i].readBigUInt64LE(64)-state.readBigUInt64LE(192+i*8);
  const dx=BigInt(c.impact.inputUnits),fee=BigInt(c.impact.feeUnits),dy=BigInt(c.impact.outputUnits);
  assert.equal(fee,(dx*state.readBigUInt64LE(176)+state.readBigUInt64LE(184)-1n)/state.readBigUInt64LE(184));
  const k=reserve(index)*reserve(1-index),newX=reserve(index)+dx-fee;
  assert.ok(newX*(reserve(1-index)-dy)>=k);assert.ok(newX*(reserve(1-index)-dy-1n)<k);
});
test('Whirlpool fixed-point tick endpoints match protocol constants',()=>{
  assert.equal(tickPrice(-443636),4295048016n);assert.equal(tickPrice(0),1n<<64n);assert.equal(tickPrice(443636),79226673515401279992447579055n);
});
test('missing market evidence cannot produce a green exit or trading grade',async()=>{
  const m=await store.market(SOL);const raw={...m.data,poolAddress:null,classic:null,trades:null};
  const c=assess(SOL,'250',raw,provenance(m));assert.equal(c.level,'red');assert.equal(c.impact,null);assert.equal(c.pool,null);
  assert.equal(c.checks[0].level,'red');
});
for(const currency of FIATS) {
  test('checkout converts '+currency.toUpperCase()+' exactly to the smallest sufficient token unit',async()=>{
    const amount=currency==='jpy' ? '850' : '6.50';
    const q=await quote({...invoice,currency,amount},store,root);
    const raw=String(snapshot.prices.response['usd-coin'][currency]);
    const digits=raw.replace('.',''),denom=10n**BigInt((raw.split('.')[1] || '').length);
    const minor=BigInt(amount.replace('.','')),scale=currency==='jpy' ? 1n : 100n;
    const target=minor*denom*1000000n,r=BigInt(digits)*scale,u=BigInt(q.units);
    assert.ok((u-1n)*r<target && u*r>=target);
    assert.equal(q.safety.impact.inputMint,USDC);assert.equal(q.provenance.mode,'snapshot');
    assert.equal(q.provenance.sources.find(x=>x.kind==='prices').url,snapshot.prices.url);
  });
}
test('small-price BONK is quoted without scientific notation or excess precision',async()=>{
  const token=CATALOG.find(t=>t.symbol==='BONK'),q=await quote({...invoice,mint:token.mint},store,root);
  assert.match(q.quantity,/^\d+(?:\.\d{1,5})?$/);assert.equal(new URL(q.payUrl).searchParams.get('amount'),q.quantity);
});
test('a thin custom token gets a real cross rate and no QR or payment links',async()=>{
  const q=await quote({...invoice,mint:snapshot.launches[0]},store,root);
  assert.equal(q.rateSource,'GeckoTerminal USD × CoinGecko FX');assert.ok(Number(q.rate)>0);
  assert.equal(q.status,'blocked');assert.equal(q.payUrl,null);assert.equal(q.blinkUrl,null);
});
test('Solana Pay encodes Unicode and reserved characters and distinguishes SPL from native SOL',()=>{
  const encoded=payUri(invoice,'1.25'),u=new URL(encoded);
  assert.equal(u.protocol,'solana:');assert.equal(u.pathname,exampleWallet);assert.equal(u.searchParams.get('amount'),'1.25');
  assert.equal(u.searchParams.get('message'),invoice.item);assert.match(encoded,/%20/);assert.match(encoded,/%2B/);assert.match(encoded,/%26/);
  assert.equal(u.searchParams.get('label'),'ClearSwap');assert.equal(u.searchParams.get('spl-token'),USDC);
  assert.equal(new URL(payUri({...invoice,mint:SOL},'1')).searchParams.has('spl-token'),false);
});
test('QR byte modules match an independent Nayuki QR reference and repeat deterministically',()=>{
  const text='solana:'+exampleWallet+'?amount=1&label=ClearSwap';
  const matrix=qrMatrix(text);
  const modules=matrix.slice(4,-4).map(row=>row.slice(4,-4).map(Number).join('')).join('');
  assert.equal(createHash('sha256').update(modules).digest('hex'),'741bbbc12325d03079dc61066415a66231ac2131ec4dd4afcfa0d2fc08944019');
  assert.deepEqual(qrMatrix(text),matrix);
  assert.match(qrSvg(text),/<path fill="#102b27" d="M/);
});
test('payment QR has a four-module quiet zone and three intact seven-module finders',()=>{
  const m=qrMatrix(payUri(invoice,'7.125')),n=m.length;
  for(let i=0;i<4;i++) for(let j=0;j<n;j++) assert.ok(!m[i][j]&&!m[n-i-1][j]&&!m[j][i]&&!m[j][n-i-1]);
  for(const [x,y] of [[4,4],[n-11,4],[4,n-11]]) {
    for(let row=0;row<7;row++) for(let col=0;col<7;col++) {
      assert.equal(m[y+row][x+col],Math.max(Math.abs(3-col),Math.abs(3-row))!==2);
    }
  }
  assert.throws(()=>qrMatrix('x'.repeat(1000)),RangeError);
});
test('base58 rejects wrong length, forbidden glyphs, token-mint recipients and invalid fiat precision',()=>{
  for(const v of ['','0OIl','1'.repeat(33),'z'.repeat(44)]) assert.throws(()=>address(v),{status:400});
  for(const changes of [{recipient:SOL},{recipient:'bad'},{mint:'0'},{currency:'xxx'},{currency:'jpy',amount:'1.2'},{amount:'0'},{item:'x'.repeat(97)}]) {
    assert.throws(()=>readInvoice({...invoice,...changes}),{status:400});
  }
});
test('valid endpoints serve JSON and assets from the local origin',async()=>{
  for(const path of ['/api/bootstrap','/api/check?mint='+SOL+'&amountUsd=50','/api/checkout?'+new URLSearchParams(invoice),'/api/actions/pay','/actions.json']) {
    const res=await api(path);assert.equal(res.status,200);assert.match(res.headers.get('content-type'),/application\/json/);assert.ok(await res.json());
  }
  for(const path of ['/','/pay','/style.css','/app.js','/brand.svg','/fonts/dm-sans-latin.woff2']) assert.equal((await api(path)).status,200);
  const q=await (await post('/api/checkout',invoice)).json();assert.ok(q.qrSvg.startsWith('<svg'));assert.equal(q.status,'warning');
});
test('invalid addresses, prices, currencies and malformed JSON receive a useful 400',async()=>{
  for(const res of [await api('/api/check',{mint:'0',amountUsd:50}),await api('/api/check',{mint:SOL,amountUsd:'-1'}),
    await post('/api/checkout',{...invoice,recipient:'bad'}),await post('/api/checkout',{...invoice,currency:'x'}),
    await post('/api/actions/pay?open=1',{account:'bad'}),
    await fetch(root+'/api/checkout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{'})]) {
    assert.equal(res.status,400);assert.equal(typeof (await res.json()).message,'string');
  }
});
test('Actions metadata, GET/OPTIONS headers, root mapping and launch action satisfy the protocol',async()=>{
  for(const method of ['GET','OPTIONS']) for(const path of ['/api/actions/pay','/actions.json']) {
    const res=await fetch(root+path,{method});assert.equal(res.status,200);
    assert.equal(res.headers.get('access-control-allow-origin'),'*');
    assert.match(res.headers.get('access-control-allow-methods'),/POST/);
    for(const h of ['Content-Type','Authorization','Content-Encoding','Accept-Encoding']) assert.ok(res.headers.get('access-control-allow-headers').includes(h));
  }
  const base=await (await api('/api/actions/pay')).json();
  assert.equal(base.type,'action');assert.match(base.icon,/^https:.*\.svg$/);
  for(const key of ['title','label','description']) assert.ok(base[key].length);
  const open=base.links.actions[0];assert.equal(open.type,'external-link');
  assert.equal((await (await post(new URL(open.href).pathname+new URL(open.href).search,{account:payer})).json()).type,'external-link');
  const rules=await (await api('/actions.json')).json();assert.ok(rules.rules.some(r=>r.apiPath==='/api/actions/pay'));
});
for(const mint of [SOL,USDC]) {
  test('Blink delivers an unsigned '+(mint===SOL ? 'native' : 'SPL')+' transfer with the reviewed units and recipient',async()=>{
    const inv={...invoice,mint},q=await (await post('/api/checkout',inv)).json();
    const link=new URL(q.blinkUrl);assert.equal(link.hostname,'dial.to');
    assert.equal(decodeURIComponent(link.searchParams.get('action').slice('solana-action:'.length)),q.actionUrl);
    const metadata=await (await api('/api/actions/pay',inv)).json();assert.equal(metadata.disabled,false);
    const button=metadata.links.actions[0],href=new URL(button.href);
    assert.equal(button.type,'transaction');assert.equal(href.searchParams.get('units'),q.units);
    const res=await post(href.pathname+href.search,{account:payer});assert.equal(res.status,200);
    const tx=unpackTx((await res.json()).transaction);assert.equal(tx.blockhash,hash);assert.equal(tx.header[0],1);
    assert.ok(tx.signatures[0].every(n=>n===0));assert.equal(tx.keys[0],payer);
    const last=tx.instructions.at(-1);
    if(mint===SOL) {
      assert.deepEqual(last.accounts,[payer,exampleWallet]);assert.equal(last.program,'11111111111111111111111111111111');
      assert.equal(last.data.readUInt32LE(0),2);assert.equal(last.data.readBigUInt64LE(4),BigInt(q.units));
    } else {
      assert.equal(last.program,TOKEN_PROGRAM);assert.equal(last.data[0],12);assert.equal(last.data[9],6);
      assert.equal(last.data.readBigUInt64LE(1),BigInt(q.units));assert.equal(last.accounts[2],associatedAccount(exampleWallet,USDC,TOKEN_PROGRAM));
      assert.deepEqual(last.accounts.slice(0,2),[associatedAccount(payer,USDC,TOKEN_PROGRAM),USDC]);assert.equal(last.accounts[3],payer);
      assert.equal(tx.instructions[0].data[0],1);
    }
    href.searchParams.set('units','1');assert.equal((await post(href.pathname+href.search,{account:payer})).status,409);
  });
}
test('high-risk checkout cannot manufacture a permitted Blink POST',async()=>{
  const inv={...invoice,mint:snapshot.launches[0]};
  const q=await (await post('/api/checkout',inv)).json();assert.equal(q.qrSvg,null);
  const metadata=await (await api('/api/actions/pay',inv)).json();
  assert.equal(metadata.disabled,true);assert.deepEqual(metadata.links.actions,[]);
  assert.equal((await post('/api/actions/pay?'+new URLSearchParams({...inv,units:q.units}),{account:payer})).status,409);
});
test('website Blink round-trips the merchant invoice through the root actions mapping',async()=>{
  const q=await (await post('/api/checkout',invoice)).json();
  const path=new URL(q.checkoutUrl).pathname;
  assert.match(path,/^\/pay\/[A-Za-z0-9_-]+$/);
  assert.equal((await api(path)).status,200);
  const metadata=await (await api(path.replace('/pay/','/api/actions/pay/'))).json();
  assert.equal(metadata.title,invoice.item);assert.ok(metadata.description.includes(invoice.recipient));
  assert.equal(new URL(metadata.links.actions[0].href).searchParams.get('units'),q.units);
});
test('a verified initialized mint without a GeckoTerminal listing gets a red card',async()=>{
  const s=await openStore({snapshot,get:async(url,body)=>{
    if(body?.method==='getAccountInfo') return snapshot.markets[snapshot.launches[0]].authority;
    const error=new Error('unindexed');error.upstream=404;throw error;
  }});
  const mint=snapshot.launches[0],market=await s.market(mint);
  const card=assess(mint,'50',market.data,provenance(market));
  assert.equal(card.level,'red');assert.equal(card.pool,null);assert.equal(card.impact,null);
  assert.equal(market.data.token.httpStatus,404);assert.equal(card.checks.length,5);
});
test('429 fallback is labelled and preserves exact original dates, concurrent requests and cooldown are shared',async()=>{
  let calls=0;
  const s=await openStore({snapshot,get:async()=>{calls++;const e=new Error('rate limited');e.upstream=429;throw e;}});
  const [a,b]=await Promise.all([s.market(SOL),s.market(SOL)]);
  assert.equal(calls,1);assert.equal(a.mode,'snapshot');assert.equal(a.reason,'Provider rate limit');
  assert.equal(a.data.authority.capturedAt,snapshot.markets[SOL].authority.capturedAt);assert.deepEqual(a,b);
  await s.market(SOL,{refresh:true});assert.equal(calls,1);
  await assert.rejects(()=>s.market(exampleWallet),{status:503});
});
test('successful provider evidence is cached as live and preserves the on-chain mint identity',async()=>{
  const records=[snapshot.prices,...Object.values(snapshot.markets[SOL])].filter(r=>r?.url);
  let calls=0;
  const get=async(url,body)=>{
    calls++;
    if(body?.method==='getAccountInfo' && body.params[1].encoding==='base64') {
      const vaults=snapshot.markets[SOL].vaults;
      return {...vaults,request:body,response:{result:{context:vaults.response.result.context,value:vaults.response.result.value[0]}}};
    }
    return structuredClone(records.find(r=>r.url===url && JSON.stringify(r.request)===JSON.stringify(body)));
  };
  const s=await openStore({snapshot,get});
  assert.equal((await s.market(SOL)).mode,'live');const count=calls;
  assert.equal((await s.market(SOL)).mode,'live');assert.equal(calls,count);
  await s.market(SOL,{refresh:true});assert.ok(calls>count);
  assert.equal(encode58(pubkey(SOL)),SOL);
});
