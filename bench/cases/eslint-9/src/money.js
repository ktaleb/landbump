/** Integer cents, so sums never drift. */
export function toCents(amount) {
  if (typeof amount === 'number') return Math.round(amount * 100);
  const clean = String(amount).replace(/[$,\s]/g, '');
  const negative = clean.startsWith('(') && clean.endsWith(')');
  const n = Math.round(parseFloat(clean.replace(/[()]/g, '')) * 100);
  return negative ? -n : n;
}

export function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`;
}

export function sum(values) {
  let total = 0;
  for (const v of values) total += toCents(v);
  return total;
}
