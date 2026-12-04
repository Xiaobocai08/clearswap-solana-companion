import {setTimeout as delay} from 'node:timers/promises';
import {RPC, GT, CG, FIATS, PRICES, CATALOG, SOL, USDC, CLASSIC_POOL, TOKEN_PROGRAM, TOKEN_2022, V4, encode58, AppError} from './catalog.mjs';
import {captureCurve} from './curves.mjs';

export async function obtain(url, body, timeout = 12000) {
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: body ? {'Content-Type': 'application/json'} : {Accept: 'application/json'},
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout)
  });
  if (!response.ok) {
    const error = new Error(new URL(url).hostname + ' returned ' + response.status);
    error.upstream = response.status;
    error.observedAt = new Date().toISOString();
    const retry = response.headers.get('retry-after');
    error.retryMs = retry ? (Number.isFinite(Number(retry)) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()) : 0;
    throw error;
  }
  const json = url.startsWith(CG + '/') ? JSON.parse(await response.text(),(key,value,context)=>
    FIATS.includes(key) && typeof value==='number' ? context.source : value) : await response.json();
  if (json.error || json.status?.error_code) throw new Error(new URL(url).hostname + ' could not return this record.');
  return {url, capturedAt: new Date().toISOString(), ...(body ? {request: body} : {}), response: json};
}

export function rpcRequest(method, params) { return {jsonrpc: '2.0', id: 1, method, params}; }
const options = encoding => ({encoding, commitment: 'confirmed'});
const mintOf = relation => relation?.data?.id?.replace(/^solana_/, '');
export function sides(pool) {
  return [mintOf(pool.relationships.base_token), mintOf(pool.relationships.quote_token)];
}
export function selectPool(pools, mint, classic) {
  const known = new Set(CATALOG.map(t => t.mint));
  const candidates = [...pools];
  if (classic && [SOL, USDC].includes(mint)) candidates.unshift(classic);
  const listed=candidates.filter(p=>sides(p).includes(mint) && Number(p.attributes.reserve_in_usd)>0)
    .sort((a,b)=>Number(b.attributes.reserve_in_usd)-Number(a.attributes.reserve_in_usd));
  const trusted=listed.filter(p=>sides(p).some(m=>m!==mint && known.has(m)));
  const shortlist=trusted.length ? trusted : listed;
  if (!shortlist.length) return null;
  const depth=Number(shortlist[0].attributes.reserve_in_usd);
  return shortlist.find(p=>p.relationships.dex.data.id==='raydium' && p.attributes.reserve_in_usd>=depth*0.5) ||
    shortlist.find(p=>p.relationships.dex.data.id==='orca' && p.attributes.reserve_in_usd>=depth*0.25) || shortlist[0];
}
export function unpackMint(record) {
  const value = record.response.result?.value;
  const parsed = value?.data?.parsed;
  if (!value || ![TOKEN_PROGRAM, TOKEN_2022].includes(value.owner) || parsed?.type !== 'mint' || !parsed.info?.isInitialized) {
    throw new AppError(400, 'This address is not an initialized SPL mint on Solana mainnet.');
  }
  const info = parsed.info;
  if (!Object.hasOwn(info,'mintAuthority') || !Object.hasOwn(info,'freezeAuthority') || !Number.isInteger(info.decimals)) {
    throw new AppError(503, 'Mainnet did not return complete mint controls.');
  }
  return {...info, program: value.owner, slot: record.response.result.context.slot};
}

function bytes(account) {
  if (account?.data?.[1] !== 'base64') throw new Error('Missing binary pool account.');
  return Buffer.from(account.data[0], 'base64');
}
function key(buffer, offset) { return encode58(buffer.subarray(offset, offset + 32)); }
export function decodeV4(record, pool) {
  const [state, ...vaults] = record.response.result.value;
  if (state?.owner !== V4) throw new Error('Pool program changed.');
  const b = bytes(state);
  if (b.length !== 752 || ![1n,6n].includes(b.readBigUInt64LE(0))) throw new Error('Pool is unavailable for swaps.');
  const sidesOnChain = vaults.map((account,i) => {
    const v = bytes(account);
    const mint = key(b, 400 + i*32);
    if (account.owner !== TOKEN_PROGRAM || v.length < 165 || key(v,0) !== mint || v[108] !== 1 ||
        key(b,336 + i*32) !== record.request.params[0][i+1]) throw new Error('Invalid pool vault.');
    const reserve = v.readBigUInt64LE(64) - b.readBigUInt64LE(192 + i*8);
    const decimals = Number(b.readBigUInt64LE(32 + i*8));
    if (reserve <= 0n || !sides(pool).includes(mint)) throw new Error('Mismatched pool reserves.');
    return {mint, reserve: String(reserve), decimals};
  });
  const fee = [b.readBigUInt64LE(176), b.readBigUInt64LE(184)];
  if (fee[1] <= fee[0]) throw new Error('Invalid pool fee.');
  return {sides:sidesOnChain, fee:fee.map(String), slot:record.response.result.context.slot};
}

export async function collectMarket(mint, get = obtain) {
  const rpc = (method,params) => get(RPC, rpcRequest(method,params));
  const authority = await rpc('getAccountInfo', [mint,options('jsonParsed')]);
  unpackMint(authority);
  async function indexed(url,empty) {
    try { return await get(url); } catch(error) {
      if(error.upstream!==404) throw error;
      return {url,capturedAt:error.observedAt || new Date().toISOString(),httpStatus:404,response:{data:empty}};
    }
  }
  const token = await indexed(GT + '/tokens/' + mint,null);
  if (token.httpStatus!==404 && token.response.data?.attributes.address !== mint) throw new Error('Missing market identity.');
  const pools = await indexed(GT + '/tokens/' + mint + '/pools?page=1',[]);
  if (!Array.isArray(pools.response.data)) throw new Error('Missing top pools.');
  const classic = [SOL,USDC].includes(mint) ? await get(GT + '/pools/' + CLASSIC_POOL) : null;
  const pool = selectPool(pools.response.data,mint,classic?.response.data);
  if (!pool) return {authority,token,pools,classic,poolAddress:null};
  const poolAddress = pool.attributes.address;
  const trades = await get(GT + '/pools/' + poolAddress + '/trades');
  if (!Array.isArray(trades.response.data)) throw new Error('Missing recent trades.');
  // Preserve actual recent executions. The 24h buy/sell counts come from pool aggregates.
  trades.response = {data:trades.response.data.slice(0,12)};
  let vaults = null;
  if (pool.relationships.dex.data.id === 'raydium') {
    const initial = await rpc('getAccountInfo',[poolAddress,options('base64')]);
    if (initial.response.result.value?.owner === V4) {
      const b = bytes(initial.response.result.value);
      const accounts = [poolAddress,key(b,336),key(b,368)];
      vaults = await rpc('getMultipleAccounts',[accounts,options('base64')]);
      decodeV4(vaults,pool);
    }
  }
  const curve=await captureCurve(pool,mint,rpc);
  return {authority,token,pools,classic,poolAddress,trades,vaults,curve};
}

export async function collectPrices(get = obtain, url = PRICES) {
  const record = await get(url);
  if (!Object.keys(record.response).length) throw new AppError(422,'CoinGecko has no fiat price for this mint.');
  return record;
}
export {delay};
