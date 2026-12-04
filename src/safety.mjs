import {CATALOG} from './catalog.mjs';
import {curveImpact} from './curves.mjs';
import {tokenUnits} from './amount.mjs';
import {unpackMint,decodeV4,sides} from './providers.mjs';

const levels = ['green','amber','red'];
const verdicts = ['Safe to swap','Use caution','High risk — think twice'];
const format = (value,opts={}) => new Intl.NumberFormat('en-US',opts).format(value);
const dollars = n => '$' + format(n,{maximumFractionDigits:2});
const compact = n => '$' + format(n,{notation:'compact',maximumFractionDigits:1});
const percent = n => n > 0 && n < 0.01 ? '<0.01%' : format(n,{maximumFractionDigits:2}) + '%';
const valid = v => v != null && v !== '' && Number.isFinite(Number(v)) && Number(v) >= 0;
const venueNames = {raydium:'Raydium', 'raydium-clmm':'Raydium', 'raydium-cpmm':'Raydium', orca:'Orca',whirlpools:'Orca', 'orca-whirlpool':'Orca', meteora:'Meteora','meteora-dlmm':'Meteora',pumpswap:'PumpSwap','pump-fun':'Pump.fun'};
const ageLabel = h => h < 1 ? Math.floor(h*60) + ' min' : h < 48 ? Math.floor(h) + 'h ' + Math.floor(h%1*60) + 'm' : Math.floor(h/24) + 'd ' + Math.floor(h%24) + 'h';

export function priceImpact(amount, market, pool, mint, sell=false) {
  const usd = Number(amount);
  if (market.curve) {
    const impact=curveImpact(market.curve,mint,sell,amount,pool,unpackMint(market.authority).decimals);
    if(impact) return impact;
  }
  if (!market.vaults) {
    const reserve = Number(pool.attributes.reserve_in_usd) / 2;
    if (!(reserve > 0)) return null;
    const impact = usd / (reserve + usd);
    return {method:'depth-estimate', percent:impact*100,lossUsd:usd*impact, feeUsd:null};
  }
  const curve = decodeV4(market.vaults,pool);
  const input = curve.sides.find(s=>(s.mint===mint)===sell);
  const output = curve.sides.find(s=>s!==input);
  const isBase = sides(pool)[0] === input.mint;
  const price = pool.attributes[isBase ? 'base_token_price_usd' : 'quote_token_price_usd'];
  if (!valid(price) || Number(price) === 0) return null;
  const gross = tokenUnits(amount,price,input.decimals,false);
  const [fn,fd] = curve.fee.map(BigInt);
  const fee = (gross*fn + fd-1n)/fd;
  const net = gross-fee;
  if (net <= 0n) return null;
  const x = BigInt(input.reserve), y = BigInt(output.reserve);
  const out = net*y/(x+net);
  // Compare the integer output to the pre-trade spot output after the fee.
  const impact = Number(net*y-out*x) / Number(net*y);
  return {method:'onchain-constant-product',percent:impact*100,lossUsd:usd*Number(net)/Number(gross)*impact,
    feeUsd:usd*Number(fee)/Number(gross),inputUnits:String(gross),outputUnits:String(out),feeUnits:String(fee),
    inputMint:input.mint,outputMint:output.mint,slot:curve.slot};
}

export function assess(mint, amount, market, provenance, sell=false) {
  const a = unpackMint(market.authority);
  const token = market.token.response.data?.attributes || {};
  const known = CATALOG.find(t => t.mint === mint);
  const symbol = known?.symbol || String(token.symbol || 'Token').slice(0,20);
  const pool = [market.classic?.response.data,...market.pools.response.data].find(p=>p && p.attributes.address===market.poolAddress);
  const data = pool?.attributes;
  const checks = [];
  const check = (id,title,severity,value,detail,why) => checks.push({id,title,level:levels[severity],value,detail,why});
  const impact = pool ? priceImpact(amount,market,pool,mint,sell) : null;
  const depth = data && valid(data.reserve_in_usd) ? Number(data.reserve_in_usd) : null;
  const dex = pool?.relationships.dex.data.id;
  const venue = venueNames[dex] || dex?.replaceAll('-',' ') || 'an indexed pool';
  const ix = impact?.percent;
  const thin = depth === null || depth < 25000 || !impact || impact.capacityExceeded || ix >= 5 ? 2 :
    depth < 100000 || ix >= 1 || impact.method === 'depth-estimate' ? 1 : 0;
  check('exit','Can you sell when you need to?',thin,impact ? percent(ix) + ' impact' : 'Depth unavailable',
    impact ? compact(depth) + ' in ' + venue + '. ' + (impact.capacityExceeded ? 'The pool cannot fill this amount from its real reserves.' :
      'A ' + dollars(Number(amount)) + (sell ? ' sale' : ' buy') + ' loses about ' + dollars(impact.lossUsd) + ' to price impact' +
      (impact.feeUsd !== null ? ', plus ' + dollars(impact.feeUsd) + ' in pool fees.' : ' before fees.')) : 'No usable liquidity quote for this mint.',
    impact?.method==='depth-estimate' ? 'This uses half the reported pool value as input-side depth in a constant-product model. Concentrated liquidity, fees and routing can change the actual fill.' :
      'This reads the pool’s pricing curve on mainnet. Larger orders move the price further. A later trade can receive a different amount.');
  const minting = a.mintAuthority !== null, freezing = a.freezeAuthority !== null;
  const extensions = (a.extensions || []).map(e=>e.extension);
  const transferRisk = extensions.some(e=>['permanentDelegate','nonTransferable','transferHook','defaultAccountState','pausableConfig'].includes(e));
  const extReview = extensions.some(e=>!['metadataPointer','tokenMetadata','groupPointer','groupMemberPointer','mintCloseAuthority'].includes(e));
  const authorityLevel = transferRisk ? 2 : minting || freezing || extReview ? 1 : 0;
  const controls = [minting && 'Minting enabled',freezing && 'freezing enabled',extReview && 'special token controls'].filter(Boolean).join(', ');
  check('authority','Can anyone mint or freeze it?',authorityLevel,controls || 'Both revoked',
    controls ? 'On-chain controls: ' + controls + '. A freeze authority can freeze this token in an account.' :
      'The mint and freeze permissions are both revoked on Solana.',
    'A mint authority can increase supply. A freeze authority can stop transfers from a token account. Some Token-2022 extensions can also restrict transfers.');
  const asOf = Date.parse(pool && pool===market.classic?.response.data ? market.classic.capturedAt : market.pools.capturedAt);
  const elapsed = asOf - Date.parse(data?.pool_created_at);
  const hours = Number.isFinite(elapsed) && elapsed >= 0 ? elapsed/3600000 : null;
  const age = hours === null ? 'Age unknown' : ageLabel(hours);
  check('age','How old is the pool?', hours === null ? 1 : hours < 24 ? 2 : hours < 168 ? 1 : 0,age,
    hours === null ? 'The provider has no confirmed creation time.' : 'This pool had traded for ' + age + ' at the time of the reading.',
    'New pools have a shorter track record. This is the pool’s age, which may differ from the token’s age.');
  const h24 = data?.transactions?.h24;
  const reversed = pool && sides(pool)[1]===mint;
  const countsKnown = valid(h24?.buys) && valid(h24?.sells);
  const buys = countsKnown ? Number(reversed ? h24.sells : h24.buys) : null;
  const sells = countsKnown ? Number(reversed ? h24.buys : h24.sells) : null;
  const share = countsKnown && buys+sells ? sells/(buys+sells) : null;
  check('pressure','Are more people selling?',share === null ? 1 : share >= 0.8 ? 2 : share >= 0.65 ? 1 : 0,
    share === null ? 'No ratio yet' : format(share,{style:'percent'}) + ' sells',
    countsKnown ? format(buys) + ' buys and ' + format(sells) + ' sells of ' + symbol + ' in the last 24 hours.' : 'The 24-hour trade split is unavailable.',
    'This counts trades in the selected token’s direction. Several trades can belong to the same person.');
  const volume = valid(data?.volume_usd?.h24) ? Number(data.volume_usd.h24) : null;
  const turnover = depth > 0 && volume !== null ? volume/depth : null;
  const trades = market.trades?.response.data || [];
  check('activity','Is anyone really trading?',turnover === null ? 1 : !trades.length || turnover === 0 ? 2 : turnover < 0.005 || turnover > 30 ? 1 : 0,
    turnover === null ? 'Activity unknown' : format(turnover,{maximumFractionDigits:2}) + '× depth',
    volume !== null ? compact(volume) + ' traded in 24 hours against ' + compact(depth) + ' in liquidity.' : 'No verified 24-hour volume.',
    'Very low turnover makes an exit less certain. Unusually high turnover can include repeated trades and does not prove demand.');
  const severity = Math.max(...checks.map(c=>levels.indexOf(c.level)));
  let summary='There is no verified pool to price an exit.';
  if (pool && impact) {
    const part=impact.capacityExceeded ? 'cannot fill this order from its real reserves' :
      'has ' + (impact.method==='depth-estimate' ? 'an estimated ' : '') + percent(ix) + ' price impact on ' + dollars(Number(amount));
    const clause=hours!==null && hours<168 ? 'opened '+age+' ago and ' :
      authorityLevel ? 'has active token controls and ' :
      share!==null && share>=0.65 ? 'has '+format(share,{style:'percent'})+' sell trades and ' :
      checks[4].level!=='green' ? 'shows unusual trading activity and ' : '';
    summary='The '+compact(depth)+' '+venue+' pool '+clause+part+(severity===0 ? ', with mint and freeze permissions revoked.' : '.');
    if (authorityLevel && (!hours || hours>=168) && !impact.capacityExceeded) {
      const control=minting && freezing ? 'mint or freeze' : minting ? 'mint' : freezing ? 'freeze' : 'restrict';
      summary='The issuer can '+control+' '+symbol+', and a '+dollars(Number(amount))+' trade has '+(impact.method==='depth-estimate' ? 'an estimated ' : '')+percent(ix)+' impact in the '+venue+' pool.';
    }
  }
  return {mint,symbol,name:known?.name || String(token.name || symbol).slice(0,80),amountUsd:Number(amount),level:levels[severity],
    verdict:verdicts[severity],summary,
    checks,impact,pool:pool ? {address:market.poolAddress,name:data.name,venue,depthUsd:depth,createdAt:data.pool_created_at,ageHours:hours,
      buys24h:buys,sells24h:sells,volume24h:volume,turnover,recentCount:trades.length,lastTradeAt:trades[0]?.attributes.block_timestamp || null} : null,
    authority:{mintAuthority:a.mintAuthority,freezeAuthority:a.freezeAuthority,slot:a.slot,program:a.program,decimals:a.decimals,extensions},provenance};
}
