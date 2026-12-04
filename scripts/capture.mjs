import {mkdir,readFile,writeFile,rename,unlink} from 'node:fs/promises';
import {CATALOG,GT,RPC,FIATS,address} from '../src/catalog.mjs';
import {collectMarket,collectPrices,obtain,delay,sides,rpcRequest} from '../src/providers.mjs';

const dir = new URL('../data/',import.meta.url);
const checkpoint = new URL('.capture-progress.json',dir);
await mkdir(dir,{recursive:true});
let memo = {};
try { memo = JSON.parse(await readFile(checkpoint,'utf8')); } catch (err) { if (err.code !== 'ENOENT') throw err; }
async function get(url,body) {
  const key = JSON.stringify([url,body]);
  const prior = memo[key];
  if (prior && Date.now()-Date.parse(prior.capturedAt) < 3600_000) return structuredClone(prior);
  for (let attempt=0; ; attempt++) {
    try {
      const record = await obtain(url,body,25000);
      memo[key] = record;
      const temp = new URL('.capture-progress.tmp',dir);
      await writeFile(temp,JSON.stringify(memo)); await rename(temp,checkpoint);
      console.log(record.capturedAt,body?.method || 'GET',url);
      if (url.startsWith(GT)) await delay(2500);
      return structuredClone(record);
    } catch (error) {
      if (attempt >= 6 || error.upstream === 404) throw error;
      const pause = Math.max(error.retryMs || 0, error.upstream === 429 ? 65000 : 4000*(attempt+1));
      console.log('Retry in',Math.ceil(pause/1000),'seconds:',error.message);
      await delay(pause);
    }
  }
}
const prices = await collectPrices(get);
for (const {coinId} of CATALOG) {
  if (!FIATS.every(f => prices.response[coinId]?.[f] > 0)) throw new Error('Incomplete prices: ' + coinId);
}
const discovery = await get(GT + '/new_pools?page=1');
const known = new Set(CATALOG.map(t=>t.mint));
const launches = [];
for (const pool of discovery.response.data) {
  const [base,quote] = sides(pool);
  const depth = Number(pool.attributes.reserve_in_usd);
  if (!known.has(base) && known.has(quote) && depth > 0 && depth < 250000 && !launches.includes(base)) launches.push(address(base));
  if (launches.length === 2) break;
}
if (!launches.length) throw new Error('No new, thin pool with a known counterasset on this page.');
const markets = {};
for (const mint of [...known,...launches]) {
  markets[mint] = await collectMarket(mint,get);
  if (!markets[mint].poolAddress) throw new Error('No indexed pool: ' + mint);
}
const referenceBlockhash = await get(RPC,rpcRequest('getLatestBlockhash',[{commitment:'confirmed'}]));
const snapshot = {schemaVersion:1,capturedAt:new Date().toISOString(),prices,discovery,launches,markets,referenceBlockhash};
const staged = new URL('.snapshot.tmp',dir);
await writeFile(staged, JSON.stringify(snapshot,null,2) + '\n');
await rename(staged,new URL('verified_consumer_snapshot.json',dir));
await unlink(checkpoint);
console.log('Verified snapshot saved:',Object.keys(markets).length,'mints.');
