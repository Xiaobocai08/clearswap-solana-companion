import {readFile} from 'node:fs/promises';
import {AppError,CATALOG,CG,FIATS} from './catalog.mjs';
import {collectMarket,collectPrices,obtain} from './providers.mjs';

export const snapshotFile = new URL('../data/verified_consumer_snapshot.json',import.meta.url);
export async function openStore({snapshot,offline = false, get=obtain} = {}) {
  snapshot ??= JSON.parse(await readFile(snapshotFile,'utf8'));
  const cache = new Map(), pending = new Map(), cooldown = new Map();
  const capped = (map,k,v) => { if (map.size >= 128 && !map.has(k)) map.delete(map.keys().next().value); map.set(k,v); };
  async function load(key,fallback,collect,{saved=false,refresh=false}={}) {
    const prior = cache.get(key);
    const savedResult = reason => {
      const archive = prior?.data || fallback;
      if (!archive) throw new AppError(503,'Live data is unavailable and this mint has no verified snapshot. Try again soon.');
      return {data:archive,mode:'snapshot',reason};
    };
    if (offline || saved) return savedResult(offline ? 'Offline mode' : 'Saved reading');
    if (!refresh && prior?.until > Date.now()) return {data:prior.data,mode:'live'};
    if (cooldown.get(key) > Date.now()) return savedResult('Provider unavailable');
    if (pending.has(key)) return pending.get(key);
    const work = (async()=>{
      try {
        const data = await collect();
        capped(cache,key,{data,until:Date.now()+60000});
        return {data,mode:'live'};
      } catch (err) {
        if (err instanceof AppError && err.status < 500) throw err;
        if (err.upstream === 404 && !fallback && !prior) throw new AppError(422,'No market or fiat rate is indexed for this mint.');
        capped(cooldown,key,Date.now()+Math.max(err.retryMs||0,err.upstream===429 ? 60000 : 10000));
        return savedResult(err.upstream===429 ? 'Provider rate limit' : 'Provider unavailable');
      } finally { pending.delete(key); }
    })();
    pending.set(key,work);
    return work;
  }
  return {
    snapshot, offline,
    list:[...CATALOG,...snapshot.launches.map(mint=>{
      const token=snapshot.markets[mint].token.response.data.attributes;
      return {mint,name:token.name,symbol:token.symbol,launch:true};
    })],
    market:(mint,opts)=>load(mint,snapshot.markets[mint],()=>collectMarket(mint,get),opts),
    prices(mint,opts) {
      const known=CATALOG.find(t=>t.mint===mint);
      if (known) return load('prices',snapshot.prices,()=>collectPrices(get),opts);
      const url=CG+'/token_price/solana?contract_addresses='+mint+'&vs_currencies='+FIATS.join(',')+'&precision=full&include_last_updated_at=true';
      return load('price/'+mint,null,()=>collectPrices(get,url),opts);
    }
  };
}
export function provenance(market,price) {
  const entries = Object.entries(market.data).filter(([,v])=>v?.capturedAt).map(([kind,v])=>({kind,url:v.url,at:v.capturedAt}));
  if (price) entries.push({kind:'prices',url:price.data.url,at:price.data.capturedAt});
  const mode = market.mode==='snapshot' || price?.mode==='snapshot' ? 'snapshot' : 'live';
  return {mode,reason:market.reason || price?.reason || null,asOf:entries.map(e=>e.at).sort()[0],sources:entries};
}
