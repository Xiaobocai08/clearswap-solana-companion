import http from 'node:http';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {AppError,SOL,RPC,CATALOG,address} from './catalog.mjs';
import {assess} from './safety.mjs';
import {openStore,provenance} from './store.mjs';
import {positiveFiat} from './amount.mjs';
import {readInvoice,quote} from './checkout.mjs';
import {obtain,rpcRequest} from './providers.mjs';
import {unsignedPayment} from './transactions.mjs';
import {qrSvg} from './qr.mjs';

const staticFiles=new Map(Object.entries({
  '/':['index.html','text/html'], '/pay':['index.html','text/html'],
  '/app.js':['app.js','text/javascript'], '/style.css':['style.css','text/css'],
  '/brand.svg':['brand.svg','image/svg+xml'],
  '/fonts/dm-sans-latin.woff2':['fonts/dm-sans-latin.woff2','font/woff2']
}));
const cors={
  'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,PUT,OPTIONS',
  'Access-Control-Allow-Headers':'Content-Type, Authorization, Content-Encoding, Accept-Encoding, X-Accept-Action-Version, X-Accept-Blockchain-Ids',
  'Access-Control-Expose-Headers':'X-Action-Version, X-Blockchain-Ids',
  'X-Action-Version':'2.4','X-Blockchain-Ids':'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
};
const publicDir=new URL('../public/',import.meta.url);
async function jsonBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new AppError(415,'Send an application/json body.');
  const chunks=[];let length=0;
  for await (const chunk of req) {
    length+=chunk.length;
    if (length>8192) throw new AppError(413,'Request is too large.');
    chunks.push(chunk);
  }
  try {
    const v=JSON.parse(Buffer.concat(chunks).toString());
    if (!v || Array.isArray(v) || typeof v!=='object') throw new Error();
    return v;
  } catch {throw new AppError(400,'Enter valid JSON.');}
}
async function latestBlockhash() {
  try {
    const r=await obtain(RPC,rpcRequest('getLatestBlockhash',[{commitment:'confirmed'}]));
    return address(r.response.result.value.blockhash,'blockhash');
  } catch {throw new AppError(503,'Mainnet is unavailable. Refresh before signing a payment.');}
}
export function makeServer({store,publicOrigin,blockhash=latestBlockhash}) {
  if (publicOrigin && (new URL(publicOrigin).protocol!=='https:' || new URL(publicOrigin).origin!==publicOrigin)) {
    throw new Error('PUBLIC_ORIGIN must be an HTTPS origin without a path.');
  }
  return http.createServer(async(req,res)=>{
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    const json=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(value));};
    try {
      const url=new URL(req.url,'http://localhost');
      const invoicePath=/^\/(pay|api\/actions\/pay)\/([A-Za-z0-9_-]{1,1500})$/.exec(url.pathname);
      const path=invoicePath ? '/'+invoicePath[1] : url.pathname;
      const origin=publicOrigin || 'http://127.0.0.1:'+req.socket.localPort;
      const q=invoicePath ? {...Object.fromEntries(new URLSearchParams(Buffer.from(invoicePath[2],'base64url').toString('utf8'))),
        units:url.searchParams.get('units')} : Object.fromEntries(url.searchParams);
      const opts={saved:q.view==='saved',refresh:q.refresh==='1'};
      const action=path==='/api/actions/pay';
      if (action || path==='/actions.json' || path==='/brand.svg') for(const [k,v] of Object.entries(cors)) res.setHeader(k,v);
      if (req.method==='OPTIONS' && (action || path==='/actions.json')) return json(200,{});
      if (!['GET','POST'].includes(req.method) || (req.method==='POST' && !action && path!=='/api/checkout')) throw new AppError(405,'Method not supported.');
      if (staticFiles.has(path)) {
        const [file,type]=staticFiles.get(path);
        res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");
        res.writeHead(200,{'Content-Type':type+(type.startsWith('text/') ? '; charset=utf-8' : '')});
        return res.end(await readFile(new URL(file,publicDir)));
      }
      if (path==='/actions.json') return json(200,{rules:[{pathPattern:'/pay/**',apiPath:'/api/actions/pay/**'},{pathPattern:'/pay',apiPath:'/api/actions/pay'},{pathPattern:'/api/actions/**',apiPath:'/api/actions/**'}]});
      if (path==='/api/bootstrap') {
        const m=await store.market(SOL,{saved:true});
        return json(200,{tokens:store.list,offline:store.offline,capturedAt:store.snapshot.capturedAt,check:assess(SOL,'250',m.data,provenance(m))});
      }
      if (path==='/api/check') {
        const mint=address(q.mint),amount=positiveFiat(q.amountUsd ?? '250');
        const market=await store.market(mint,opts);
        return json(200,assess(mint,amount,market.data,provenance(market)));
      }
      if (path==='/api/checkout') {
        const invoice=readInvoice(req.method==='POST' ? await jsonBody(req) : q);
        const result=await quote(invoice,store,origin,opts);
        return json(200,{...result,qrSvg:result.payUrl ? qrSvg(result.payUrl) : null});
      }
      if (action) {
        const base={type:'action',icon:origin+'/brand.svg',title:'ClearSwap checkout',label:'Review payment'};
        if (!invoicePath && !url.searchParams.size && req.method==='GET') return json(200,{...base,
          description:'Create a local-currency payment request and review the token before paying.',
          links:{actions:[{type:'external-link',label:'Create a checkout',href:origin+path+'?open=1'}]}});
        if (q.open==='1' && req.method==='POST') {
          address((await jsonBody(req)).account,'payer');
          return json(200,{type:'external-link',externalLink:origin+'/pay'});
        }
        const invoice=readInvoice(q);
        const result=await quote(invoice,store,origin,{});
        const label='Pay '+result.quantity+' '+result.symbol;
        if (req.method==='GET') {
          const explanation=result.provenance.mode==='snapshot' ? 'Verified snapshot from '+result.provenance.asOf+'. ' : '';
          return json(200,{...base,title:invoice.item,label,description:explanation+invoice.amount+' '+invoice.currency.toUpperCase()+
            ' to '+invoice.recipient+'. '+result.safety.verdict+'. '+result.safety.summary,disabled:result.blocked,
            ...(result.blocked ? {error:{message:'This token has a high-risk payment check.'}} : {}),
            links:{actions:result.blocked ? [] : [{type:'transaction',label,href:result.actionUrl+'&units='+result.units}]}});
        }
        const payer=address((await jsonBody(req)).account,'payer');
        if (result.blocked) throw new AppError(409,'Payment blocked by the token safety check.');
        if (q.units!==result.units) throw new AppError(409,'The quote changed. Reopen the Blink to review the current payment.');
        const transaction=unsignedPayment({payer,...invoice,units:result.units,decimals:result.safety.authority.decimals,
          program:result.safety.authority.program,blockhash:await blockhash()});
        return json(200,{type:'transaction',transaction,message:label+' for '+invoice.item});
      }
      throw new AppError(404,'Page or endpoint not found.');
    } catch (error) {
      if (res.headersSent) return res.end();
      json(error instanceof AppError ? error.status : 503,{message:error instanceof AppError ? error.message : 'The data provider is temporarily unavailable.'});
    }
  });
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const store=await openStore({offline:process.env.OFFLINE==='1'});
  const port=Number(process.env.PORT || 4177);
  makeServer({store,publicOrigin:process.env.PUBLIC_ORIGIN}).listen(port,process.env.HOST || '127.0.0.1',()=>{
    console.log('ClearSwap listening on port '+port+' · '+(store.offline ? 'verified snapshot' : 'live with verified fallback'));
  });
}
