import {AppError} from './catalog.mjs';

export const MAX_UNITS = (1n << 64n) - 1n;
export function positiveFiat(value, currency = 'usd') {
  const s = String(value ?? '');
  const pattern = currency === 'jpy' ? /^\d{1,10}$/ : /^\d{1,10}(?:\.\d{1,2})?$/;
  if (!pattern.test(s) || Number(s) <= 0 || Number(s) > 1000000000) {
    throw new AppError(400, 'Enter a positive fiat amount in whole yen or up to two decimal places.');
  }
  return s;
}
export function fraction(decimal) {
  const match = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(decimal));
  if (!match) throw new Error('Expected a positive decimal rate.');
  const [,whole,frac='',exponent='0'] = match;
  const scale = frac.length - Number(exponent);
  const n = BigInt(whole + frac);
  return scale < 0 ? [n * 10n ** BigInt(-scale),1n] : [n,10n ** BigInt(scale)];
}
export function tokenUnits(fiat, rate, decimals, roundUp = true) {
  const [value,scale] = fraction(fiat);
  const [price,priceScale] = Array.isArray(rate) ? rate : fraction(rate);
  if (!price) throw new AppError(503,'No positive price is available for this token.');
  const numerator = value * priceScale * 10n ** BigInt(decimals);
  const denominator = price * scale;
  return (numerator + (roundUp ? denominator-1n : 0n)) / denominator;
}
export function displayUnits(units,decimals) {
  const digits = units.toString().padStart(decimals+1,'0');
  if (!decimals) return digits;
  const tail = digits.slice(-decimals).replace(/0+$/,'');
  return digits.slice(0,-decimals) + (tail ? '.' + tail : '');
}
