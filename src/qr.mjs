// QR Model 2, byte mode, error correction M, versions 1–20.
// Block sizes from ISO/IEC 18004. Four white modules surround every exported matrix.
const ecc = [0,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26];
const blocks = [0,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16];
const masks = [
  (x,y)=>(x+y)%2, (x,y)=>y%2, x=>x%3, (x,y)=>(x+y)%3,
  (x,y)=>(Math.floor(y/2)+Math.floor(x/3))%2, (x,y)=>x*y%2+x*y%3,
  (x,y)=>(x*y%2+x*y%3)%2, (x,y)=>((x+y)%2+x*y%3)%2
];

function layout(version) {
  const size = version*4+17;
  const grid = Array.from({length:size},()=>Array(size).fill(null));
  const paint = (x,y,value) => { if (x>=0 && y>=0 && x<size && y<size) grid[y][x]=Boolean(value); };
  for (let i=0;i<size;i++) { paint(i,6,i%2===0); paint(6,i,i%2===0); }
  for (const [cx,cy] of [[3,3],[size-4,3],[3,size-4]]) {
    for (let y=-4;y<=4;y++) for (let x=-4;x<=4;x++) {
      const edge = Math.max(Math.abs(x),Math.abs(y));
      paint(cx+x,cy+y,edge!==2 && edge!==4);
    }
  }
  if (version>1) {
    const count = Math.floor(version/7)+2;
    const step = Math.floor((version*4+count*2+1)/(count*2-2))*2;
    const centers = [6];
    for (let i=count-2;i>=0;i--) centers.push(size-7-step*i);
    for (const cy of centers) for (const cx of centers) {
      if ((cx===6 && (cy===6 || cy===size-7)) || (cx===size-7 && cy===6)) continue;
      for (let y=-2;y<=2;y++) for (let x=-2;x<=2;x++) paint(cx+x,cy+y,Math.max(Math.abs(x),Math.abs(y))!==1);
    }
  }
  if (version>=7) {
    const info = bch(version,12,0x1f25);
    for (let i=0;i<18;i++) {
      const a = size-11+i%3,b = Math.floor(i/3);
      paint(a,b,(info>>i)&1); paint(b,a,(info>>i)&1);
    }
  }
  formatBits(grid,0);
  return grid;
}
function bch(data,shift,polynomial) {
  let remainder=data<<shift;
  for (let i=31-Math.clz32(remainder);i>=shift;i--) {
    if (remainder&(1<<i)) remainder^=polynomial<<(i-shift);
  }
  return data<<shift|remainder;
}
function formatBits(grid,mask) {
  const size=grid.length, bits=bch(mask,10,0x537)^0x5412; // M has format field 00.
  const bit=i=>Boolean(bits&(1<<i));
  for (let i=0;i<6;i++) grid[i][8]=bit(i);
  grid[7][8]=bit(6); grid[8][8]=bit(7); grid[8][7]=bit(8);
  for (let i=9;i<15;i++) grid[8][14-i]=bit(i);
  for (let i=0;i<8;i++) grid[8][size-1-i]=bit(i);
  for (let i=8;i<15;i++) grid[size-15+i][8]=bit(i);
  grid[size-8][8]=true;
}
function gfMultiply(a,b) {
  let product=0;
  for (;b;b>>=1) {
    if (b&1) product^=a;
    a=(a<<1)^((a&128) ? 0x11d : 0);
  }
  return product;
}
function parity(bytes,length) {
  let generator=[1], root=1;
  for (let i=0;i<length;i++) {
    const next=Array(generator.length+1).fill(0);
    generator.forEach((v,j)=>{next[j]^=v; next[j+1]^=gfMultiply(v,root);});
    generator=next; root=gfMultiply(root,2);
  }
  const buffer=[...bytes,...Array(length).fill(0)];
  for (let i=0;i<bytes.length;i++) {
    const factor=buffer[i];
    generator.forEach((v,j)=>{buffer[i+j]^=gfMultiply(v,factor);});
  }
  return buffer.slice(-length);
}
function stream(bytes,v,capacity,rawCount) {
  const bits=[];
  const put=(value,n)=>{for(let i=n-1;i>=0;i--) bits.push((value>>i)&1);};
  put(4,4); put(bytes.length,v<10 ? 8 : 16);
  for (const b of bytes) put(b,8);
  put(0,Math.min(4,capacity*8-bits.length));
  while(bits.length%8) bits.push(0);
  const data=[];
  for(let i=0;i<bits.length;i+=8) data.push(bits.slice(i,i+8).reduce((n,b)=>n*2+b,0));
  for(let i=0;data.length<capacity;i++) data.push(i%2 ? 0x11 : 0xec);
  const count=blocks[v],shortLength=Math.floor(rawCount/count)-ecc[v];
  const shortCount=count-rawCount%count;
  const chunks=[],remainders=[];
  let offset=0;
  for(let i=0;i<count;i++) {
    const len=shortLength+Number(i>=shortCount);
    const chunk=data.slice(offset,offset+len);
    offset+=len;chunks.push(chunk);remainders.push(parity(chunk,ecc[v]));
  }
  const words=[];
  for(const group of [chunks,remainders]) {
    for(let j=0;j<group.at(-1).length;j++) for(const block of group) if(j<block.length) words.push(block[j]);
  }
  return words;
}
function penalty(grid) {
  const n=grid.length;
  let total=0,dark=0;
  function line(row) {
    let run=0,last=null;
    for(const cell of row) {
      run=cell===last ? run+1 : 1; last=cell;
      if(run===5) total+=3;
      if(run>5) total++;
    }
    const pattern=row.map(Number).join('');
    for(let i=0;i<=n-11;i++) if(['10111010000','00001011101'].includes(pattern.slice(i,i+11))) total+=40;
  }
  for(let i=0;i<n;i++) {
    line(grid[i]);line(grid.map(row=>row[i]));
    for(let j=0;j<n;j++) {
      const c=grid[i][j];dark+=Number(c);
      if(i && j && c===grid[i-1][j] && c===grid[i][j-1] && c===grid[i-1][j-1]) total+=3;
    }
  }
  return total+10*Math.floor(Math.abs(dark*20/(n*n)-10));
}
export function qrMatrix(text) {
  const bytes=new TextEncoder().encode(text);
  for(let v=1;v<blocks.length;v++) {
    const base=layout(v), n=base.length;
    const rawCount=Math.floor(base.flat().filter(c=>c===null).length/8);
    const capacity=rawCount-ecc[v]*blocks[v];
    if(4+(v<10 ? 8 : 16)+bytes.length*8>capacity*8) continue;
    const words=stream(bytes,v,capacity,rawCount);
    let best=null,score=Infinity;
    for(let m=0;m<8;m++) {
      const grid=base.map(row=>row.slice());
      formatBits(grid,m);
      let i=0,up=true;
      for(let right=n-1;right>=1;right-=2) {
        if(right===6) right=5;
        for(let k=0;k<n;k++) for(const x of [right,right-1]) {
          const y=up ? n-1-k : k;
          if(base[y][x]!==null) continue;
          const value=(words[i>>3]>>(7-i%8))&1;
          grid[y][x]=Boolean(value^Number(masks[m](x,y)===0)); i++;
        }
        up=!up;
      }
      const current=penalty(grid);
      if(current<score) {score=current;best=grid;}
    }
    return Array.from({length:n+8},(_,y)=>Array.from({length:n+8},(_,x)=>best[y-4]?.[x-4]??false));
  }
  throw new RangeError('Payment link is too long for this QR code.');
}
export function qrSvg(text) {
  const matrix=qrMatrix(text),size=matrix.length;
  const runs=[];
  matrix.forEach((row,y)=>{
    for(let x=0;x<size;x++) if(row[x]) {
      const start=x;
      while(x+1<size && row[x+1]) x++;
      const width=x-start+1;
      runs.push('M'+start+' '+y+'h'+width+'v1h-'+width+'z');
    }
  });
  return '<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Solana Pay QR code" viewBox="0 0 '+size+' '+size+'" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path fill="#102b27" d="'+runs.join('')+'"/></svg>';
}
