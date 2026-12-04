import {createHash} from 'node:crypto';
import {address,encode58,SOL,AppError} from './catalog.mjs';

const SYSTEM='11111111111111111111111111111111';
const ASSOCIATED='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const alphabet='123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const p=(1n<<255n)-19n;
const mod=n=>(n%p+p)%p;
function power(n,e) {
  let result=1n;
  for(n=mod(n);e;e>>=1n,n=n*n%p) if(e&1n) result=result*n%p;
  return result;
}
const d=mod(-121665n*power(121666n,p-2n));
function pointOnCurve(bytes) {
  const bits=BigInt('0x'+Buffer.from(bytes).reverse().toString('hex'));
  const y=bits&((1n<<255n)-1n);
  if(y>=p) return false;
  const y2=y*y%p;
  const numerator=mod(y2-1n), denominator=mod(d*y2+1n);
  if(!denominator) return false;
  if(!numerator) return (bits>>255n)===0n;
  return power(numerator*denominator,(p-1n)/2n)===1n;
}
export function pubkey(key) {
  address(key,'public key');
  let v=0n;
  for(const c of key) v=v*58n+BigInt(alphabet.indexOf(c));
  return Buffer.from(v.toString(16).padStart(64,'0'),'hex');
}
export function associatedAccount(owner,mint,program) {
  return deriveAddress([pubkey(owner),pubkey(program),pubkey(mint)],ASSOCIATED);
}
export function deriveAddress(seeds,program) {
  for(let bump=255;bump>=0;bump--) {
    const digest=createHash('sha256').update(Buffer.concat([...seeds,Buffer.from([bump]),pubkey(program),Buffer.from('ProgramDerivedAddress')])).digest();
    if(!pointOnCurve(digest)) return encode58(digest);
  }
  throw new Error('Cannot derive associated account.');
}
function short(n) {
  const a=[];
  do { const low=n&127;n>>>=7;a.push(low|(n ? 128 : 0)); } while(n);
  return Buffer.from(a);
}
function u64(n) {
  const b=Buffer.alloc(8);b.writeBigUInt64LE(BigInt(n));return b;
}
export function unsignedPayment({payer,recipient,mint,units,decimals,program,blockhash}) {
  if(payer===recipient) throw new AppError(400,'Choose a payment wallet different from the recipient.');
  // Wallet fills the sole signature slot. The server never signs or sends a payment.
  const instructions=[];
  if(mint===SOL) {
    instructions.push({program:SYSTEM,accounts:[payer,recipient],writable:[payer,recipient],
      data:Buffer.concat([Buffer.from([2,0,0,0]),u64(units)])});
  } else {
    const source=associatedAccount(payer,mint,program),target=associatedAccount(recipient,mint,program);
    instructions.push({program:ASSOCIATED,accounts:[payer,target,recipient,mint,SYSTEM,program],writable:[payer,target],data:Buffer.from([1])});
    instructions.push({program,accounts:[source,mint,target,payer],writable:[source,target],data:Buffer.concat([Buffer.from([12]),u64(units),Buffer.from([decimals])])});
  }
  const writable=new Set([payer,...instructions.flatMap(i=>i.writable)]);
  const keys=[...new Set([...writable,...instructions.flatMap(i=>[...i.accounts,i.program])])];
  const message=Buffer.concat([
    Buffer.from([1,0,keys.length-writable.size]),short(keys.length),...keys.map(pubkey),pubkey(blockhash),short(instructions.length),
    ...instructions.map(i=>Buffer.concat([Buffer.from([keys.indexOf(i.program)]),short(i.accounts.length),
      Buffer.from(i.accounts.map(k=>keys.indexOf(k))),short(i.data.length),i.data]))
  ]);
  return Buffer.concat([short(1),Buffer.alloc(64),message]).toString('base64');
}
