import {createHash} from 'node:crypto';
import {SOL,TOKEN_PROGRAM,encode58} from './catalog.mjs';
import {pubkey,deriveAddress} from './transactions.mjs';
import {tokenUnits} from './amount.mjs';

const ORCA='whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc';
const PUMP='6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
const binary={encoding:'base64',commitment:'confirmed'};
const Q=1n<<64n;
const ceil=(a,b)=>(a+b-1n)/b;
const key=(bytes,offset)=>encode58(bytes.subarray(offset,offset+32));
const buffer=account=>Buffer.from(account.data[0],'base64');
const u128=(b,o)=>b.readBigUInt64LE(o)+(b.readBigUInt64LE(o+8)<<64n);
const discriminator=name=>createHash('sha256').update('account:'+name).digest().subarray(0,8);
const isType=(b,name)=>b.subarray(0,8).equals(discriminator(name));
const arrayKey=(pool,start)=>deriveAddress([Buffer.from('tick_array'),pubkey(pool),Buffer.from(String(start))],ORCA);
const alignment=(tick,spacing)=>Math.floor(tick/(spacing*88))*spacing*88;

// Q96 and Q64 fixed-point multipliers used by the Whirlpool tick-index representation.
const positive=[79232123823359799118286999567n,79236085330515764027303304731n,79244008939048815603706035061n,79259858533276714757314932305n,79291567232598584799939703904n,79355022692464371645785046466n,79482085999252804386437311141n,79736823300114093921829183326n,80248749790819932309965073892n,81282483887344747381513967011n,83390072131320151908154831281n,87770609709833776024991924138n,97234110755111693312479820773n,119332217159966728226237229890n,179736315981702064433883588727n,407748233172238350107850275304n,2098478828474011932436660412517n,55581415166113811149459800483533n,38992368544603139932233054999993551n];
const negative=[18445821805675392311n,18444899583751176498n,18443055278223354162n,18439367220385604838n,18431993317065449817n,18417254355718160513n,18387811781193591352n,18329067761203520168n,18212142134806087854n,17980523815641551639n,17526086738831147013n,16651378430235024244n,15030750278693429944n,12247334978882834399n,8131365268884726200n,3584323654723342297n,696457651847595233n,26294789957452057n,37481735321082n];
export function tickPrice(tick) {
  const shift=tick<0 ? 64n : 96n,table=tick<0 ? negative : positive;
  let ratio=1n<<shift;
  for(let i=0;i<table.length;i++) if(Math.abs(tick)&(1<<i)) ratio=ratio*table[i]>>shift;
  return tick<0 ? ratio : ratio>>32n;
}

export async function captureCurve(pool,mint,rpc) {
  const dex=pool.relationships.dex.data.id, id=pool.attributes.address;
  if(!['orca','pump-fun'].includes(dex)) return null;
  const initial=await rpc('getAccountInfo',[id,binary]);
  const state=initial.response.result.value;
  if(!state) return null;
  const b=buffer(state);
  if(dex==='pump-fun') {
    const quote=pool.relationships.quote_token.data.id.slice(7);
    if(state.owner!==PUMP || !isType(b,'BondingCurve') || quote!==SOL ||
      deriveAddress([Buffer.from('bonding-curve'),pubkey(mint)],PUMP)!==id) return null;
    return {...initial,kind:'pump'};
  }
  if(state.owner!==ORCA || !isType(b,'Whirlpool') || b.length!==653) return null;
  const space=b.readUInt16LE(41);
  if(!space || space!==b.readUInt16LE(43)) return null; // Adaptive fees require oracle state.
  const start=alignment(b.readInt32LE(81),space);
  const starts=[-2,-1,0,1,2].map(i=>start+i*space*88);
  const keys=[id,key(b,101),key(b,181),...starts.map(index=>arrayKey(id,index))];
  const rec=await rpc('getMultipleAccounts',[keys,binary]);
  if(rec.response.result.value.slice(1,3).some(a=>a?.owner!==TOKEN_PROGRAM)) return null;
  return {...rec,kind:'whirlpool',starts};
}
function ticksIn(account,start,space,pool) {
  if(!account) return [];
  if(account.owner!==ORCA) throw new Error('Unexpected tick array owner.');
  const b=buffer(account),fixed=isType(b,'TickArray');
  if((!fixed && !isType(b,'DynamicTickArray')) || b.readInt32LE(8)!==start || key(b,fixed ? 12+88*113 : 12)!==pool) {
    throw new Error('Tick array does not belong to this pool.');
  }
  const result=[];
  let offset=fixed ? 12 : 60;
  for(let i=0;i<88;i++) {
    const active=b[offset]===1;
    if(active) result.push({tick:start+i*space,net:BigInt.asIntN(128,u128(b,offset+1))});
    offset+=fixed || active ? 113 : 1;
  }
  return result;
}
function whirlQuote(curve,mint,sell,amount,pool) {
  const [state,mintA,mintB,...arrays]=curve.response.result.value;
  const b=buffer(state),poolId=pool.attributes.address;
  const a=key(b,101),z=key(b,181);
  if(![a,z].includes(mint)) return null;
  const aToB=sell ? mint===a : mint===z;
  const input=aToB ? a : z;
  const dec=buffer(aToB ? mintA : mintB)[44];
  const usdPrice=pool.attributes[(pool.relationships.base_token.data.id==='solana_'+input ? 'base' : 'quote')+'_token_price_usd'];
  if(!(Number(usdPrice)>0)) return null;
  const gross=tokenUnits(amount,usdPrice,dec,false);
  const startPrice=u128(b,65),current=b.readInt32LE(81),spacing=b.readUInt16LE(41);
  const width=88*spacing;
  if(current<curve.starts[0] || current>=curve.starts.at(-1)+width) return null;
  const ticks=arrays.flatMap((arr,i)=>ticksIn(arr,curve.starts[i],spacing,poolId))
    .filter(t=>aToB ? t.tick<=current : t.tick>current).sort((l,r)=>aToB ? r.tick-l.tick : l.tick-r.tick);
  const edge=aToB ? curve.starts[0] : curve.starts.at(-1)+width-1;
  ticks.push({tick:Math.max(-443636,Math.min(443636,edge)),net:0n});
  let remaining=gross,fee=0n,out=0n,liq=u128(b,49),sqrt=startPrice;
  const feeRate=BigInt(b.readUInt16LE(45)),one=1000000n;
  for(const t of ticks) {
    if(remaining===0n) break;
    const bound=tickPrice(t.tick);
    const delta=aToB ? sqrt-bound : bound-sqrt;
    if(delta<0n || liq<0n) return null;
    const toBoundary=aToB ? ceil(liq*Q*delta,sqrt*bound) : ceil(liq*delta,Q);
    const available=remaining*(one-feeRate)/one;
    const cross=available>=toBoundary;
    const next=cross ? bound : aToB ? ceil(liq*Q*sqrt,liq*Q+available*sqrt) : sqrt+available*Q/liq;
    const move=aToB ? sqrt-next : next-sqrt;
    const used=aToB ? ceil(liq*Q*move,sqrt*next) : ceil(liq*move,Q);
    const stepFee=cross ? ceil(used*feeRate,one-feeRate) : remaining-used;
    out+=aToB ? liq*move/Q : liq*Q*move/(sqrt*next);
    remaining-=used+stepFee;fee+=stepFee;sqrt=next;
    if(cross) liq+=aToB ? -t.net : t.net;
  }
  if(remaining>0n || gross<=fee) return null;
  const spotNumer=aToB ? startPrice**2n : Q**2n,spotDenom=aToB ? Q**2n : startPrice**2n;
  const fraction=Number((gross-fee)*spotNumer-out*spotDenom)/Number((gross-fee)*spotNumer);
  return {method:'onchain-whirlpool',percent:fraction*100,lossUsd:Number(amount)*Number(gross-fee)/Number(gross)*fraction,
    feeUsd:Number(amount)*Number(fee)/Number(gross),inputUnits:String(gross),outputUnits:String(out),feeUnits:String(fee),
    inputMint:input,outputMint:aToB ? z : a,slot:curve.response.result.context.slot};
}
function pumpQuote(curve,mint,sell,amount,pool,decimals) {
  const b=buffer(curve.response.result.value);
  if(b[48] || (b.length>=115 && !['11111111111111111111111111111111',SOL].includes(key(b,83)))) return null;
  const vBase=b.readBigUInt64LE(8), vQuote=b.readBigUInt64LE(16);
  const realOut=b.readBigUInt64LE(sell ? 32 : 24);
  const usdPrice=pool.attributes[sell ? 'base_token_price_usd' : 'quote_token_price_usd'];
  if(!(Number(usdPrice)>0)) return null;
  const gross=tokenUnits(amount,usdPrice,sell ? decimals : 9,false);
  if(!gross || !vBase || !vQuote) return null;
  const x=sell ? vBase : vQuote,y=sell ? vQuote : vBase;
  const out=gross*y/(x+gross);
  // Isolate price impact at the requested curve input. Creator and protocol fees are separate.
  const impact=Number(gross*y-out*x)/Number(gross*y);
  return {method:'onchain-bonding-curve',percent:impact*100,lossUsd:Number(amount)*impact,feeUsd:null,
    inputUnits:String(gross),outputUnits:String(out),capacityExceeded:out>realOut,inputMint:sell ? mint : SOL,outputMint:sell ? SOL : mint,
    slot:curve.response.result.context.slot};
}
export function curveImpact(curve,mint,sell,amount,pool,decimals) {
  if(curve.kind==='whirlpool') return whirlQuote(curve,mint,sell,amount,pool);
  if(curve.kind==='pump') return pumpQuote(curve,mint,sell,amount,pool,decimals);
  return null;
}
