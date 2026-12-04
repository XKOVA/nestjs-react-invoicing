/** Gives immediate input guidance without rounding or granting financial authority. The API revalidates all amounts. */
export function amountError(value: string, decimals = 6): string | undefined {
  const match = /^(0|[1-9]\d{0,12})(?:\.(\d+))?$/.exec(value);
  if (!match)
    return 'Enter a positive number, such as 25. No signs, spaces or exponent notation.';
  if ((match[2]?.length ?? 0) > decimals)
    return `Use at most ${decimals} decimal places for this asset.`;
  if (BigInt(value.replace('.', '')) === 0n)
    return 'Enter an amount greater than zero.';
  return undefined;
}

/** Removes display-only trailing zeros and groups digits without floating-point conversion or precision loss. */
export function displayAmount(value: string): string {
  const [whole = '0', fraction] = value.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return fraction === undefined
    ? grouped
    : `${grouped}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
}
