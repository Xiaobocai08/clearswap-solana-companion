export const SOL = 'So11111111111111111111111111111111111111112';
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
export const FIATS = ['usd', 'eur', 'gbp', 'jpy', 'cad', 'sgd'];
export const CATALOG = [
  ['SOL', 'Solana', SOL, 'solana'],
  ['USDC', 'USD Coin', USDC, 'usd-coin'],
  ['JUP', 'Jupiter', 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN', 'jupiter-exchange-solana'],
  ['RAY', 'Raydium', '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R', 'raydium'],
  ['JTO', 'Jito', 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL', 'jito-governance-token'],
  ['BONK', 'Bonk', 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', 'bonk'],
  ['WIF', 'dogwifhat', 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm', 'dogwifcoin']
].map(([symbol, name, mint, coinId]) => ({symbol, name, mint, coinId}));

export const RPC = 'https://api.mainnet-beta.solana.com';
export const GT = 'https://api.geckoterminal.com/api/v2/networks/solana';
export const CG = 'https://api.coingecko.com/api/v3/simple';
export const CLASSIC_POOL = '58oQChx4yWmvKdwLLZzBi4ChoCc2fqCUWBkwMihLYQo2';
export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const V4 = '675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8';
export const PRICES = CG + '/price?ids=' + CATALOG.map(t => t.coinId).join(',') +
  '&vs_currencies=' + FIATS.join(',') + '&precision=full&include_last_updated_at=true';

export class AppError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
export function encode58(bytes) {
  let number = 0n;
  for (const byte of bytes) number = number * 256n + BigInt(byte);
  let result = '';
  while (number) {
    result = alphabet[Number(number % 58n)] + result;
    number /= 58n;
  }
  for (const byte of bytes) {
    if (byte) break;
    result = '1' + result;
  }
  return result;
}
export function address(value, label = 'mint') {
  if (typeof value === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(value)) {
    let n = 0n;
    for (const c of value) n = n * 58n + BigInt(alphabet.indexOf(c));
    const size = (n ? Math.ceil(n.toString(16).length / 2) : 0) + value.match(/^1*/)[0].length;
    if (size === 32) return value;
  }
  throw new AppError(400, 'Enter a valid 32-byte Solana ' + label + ' address.');
}
