/**
 * Normalises a phone number to WhatsApp digits (country code, no "+").
 * Brunei numbers are 7 digits, so a bare 7-digit number gets the 673 prefix.
 * Returns null if it doesn't look like a phone number.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = String(raw).replace(/[\s\-().]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  else if (digits.startsWith('00')) digits = digits.slice(2);
  if (!/^\d+$/.test(digits)) return null;
  if (digits.length === 7) return `673${digits}`;
  if (digits.length < 8 || digits.length > 15) return null;
  return digits;
}

export function displayPhone(digits: string): string {
  if (digits.startsWith('673') && digits.length === 10) return `+673 ${digits.slice(3)}`;
  return `+${digits}`;
}
