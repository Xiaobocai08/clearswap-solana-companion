import {CATALOG,FIATS,SOL,TOKEN_PROGRAM,AppError,address} from './catalog.mjs';
import {positiveFiat,tokenUnits,displayUnits,MAX_UNITS,fraction} from './amount.mjs';
import {assess} from './safety.mjs';
import {provenance} from './store.mjs';

export function readInvoice(input) {
  const item=String(input.item ?? '').trim();
  if (!item || Buffer.byteLength(item)>96 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(item)) throw new AppError(400,'Enter an item name of up to 96 UTF-8 bytes.');
  const recipient=address(input.recipient,'recipient wallet');
  if (recipient==='11111111111111111111111111111111' || CATALOG.some(t=>t.mint===recipient)) throw new AppError(400,'Use a recipient wallet address for this payment.');
  const currency=String(input.currency ?? 'usd').toLowerCase();
  if (!FIATS.includes(currency)) throw new AppError(400,'Choose a supported local currency.');
  const amount=positiveFiat(input.amount,currency);
  const mint=address(CATALOG.find(t=>t.symbol.toLowerCase()===String(input.token).toLowerCase())?.mint || input.mint || input.token);
  return {item,recipient,currency,amount,mint};
}
export function payUri({recipient,item,mint},quantity) {
  const params=new URLSearchParams({amount:quantity});
  if (mint!==SOL) params.set('spl-token',mint);
  params.set('label','ClearSwap');params.set('message',item);
  return 'solana:'+recipient+'?'+params.toString().replaceAll('+','%20');
}
export async function quote(invoice,store,origin,opts) {
  const {mint,currency,amount}=invoice;
  const market=await store.market(mint,opts);
  const listed=CATALOG.find(t=>t.mint===mint);
  let prices,rate,rateLabel,source='CoinGecko',usd;
  try {
    prices=await store.prices(mint,opts);
    const row=prices.data.response[listed?.coinId || mint];
    if (!(row?.[currency]>0 && row.usd>0)) throw new AppError(422,'CoinGecko has no price for this mint.');
    rate=row[currency];rateLabel=String(rate);usd=Number(amount)*Number(row.usd)/Number(rate);
  } catch (error) {
    if (listed || !(error instanceof AppError) || ![422,503].includes(error.status)) throw error;
    prices=await store.prices(SOL,opts);
    const fx=prices.data.response.solana;
    const tokenUsd=market.data.token.response.data?.attributes?.price_usd;
    if (!(tokenUsd>0 && fx?.[currency]>0 && fx.usd>0)) throw new AppError(422,'No verified price is available for this token.');
    const [t,ts]=fraction(tokenUsd),[f,fs]=fraction(fx[currency]),[d,ds]=fraction(fx.usd);
    rate=[t*f*ds,ts*fs*d];rateLabel=String(Number(rate[0])/Number(rate[1]));
    usd=Number(amount)*Number(fx.usd)/Number(fx[currency]);source='GeckoTerminal USD × CoinGecko FX';
  }
  const row=prices.data.response[source==='CoinGecko' ? (listed?.coinId || mint) : 'solana'];
  const meta=provenance(market,prices);
  if (row.last_updated_at) {
    meta.priceAt=new Date(row.last_updated_at*1000).toISOString();
    if (Date.now()-Date.parse(meta.priceAt)>10*60_000) {meta.mode='snapshot';meta.reason='Saved price reading';}
  }
  // Preserve fractional cents when screening very small non-USD invoices.
  const safety=assess(mint,String(usd),market.data,meta,true);
  const units=tokenUnits(amount,rate,safety.authority.decimals);
  if (units<=0n || units>MAX_UNITS) throw new AppError(400,'This amount exceeds the token transfer limit.');
  const quantity=displayUnits(units,safety.authority.decimals);
  const extensionReview=safety.authority.program!==TOKEN_PROGRAM && safety.authority.extensions.some(e=>!['metadataPointer','tokenMetadata','groupPointer','groupMemberPointer','mintCloseAuthority'].includes(e));
  const blocked=safety.level==='red' || extensionReview;
  const status=blocked ? 'blocked' : safety.level==='amber' ? 'warning' : 'clear';
  const params=new URLSearchParams(invoice);
  const actionUrl=origin+'/api/actions/pay?'+params;
  const checkoutUrl=origin+'/pay/'+Buffer.from(params.toString()).toString('base64url');
  const publicBlink=origin.startsWith('https://');
  const blinkUrl=publicBlink ? 'https://dial.to/?'+new URLSearchParams({action:'solana-action:'+encodeURIComponent(actionUrl)}) : checkoutUrl;
  return {invoice,symbol:safety.symbol,quantity,units:String(units),rate:rateLabel,rateSource:source,usdValue:usd,
    status,blocked,safety,provenance:meta,payUrl:blocked ? null : payUri(invoice,quantity),actionUrl,checkoutUrl,
    blinkUrl:blocked ? null : blinkUrl,publicBlink};
}
