/**
 * GST identity: how a GSTIN is built and the state codes. Sources and their status are in
 * docs/tax-rules.md (T33 and T34). No tax rate lives here.
 */
export const STATE_CODES = [
  '01', '02', '03', '04', '05', '06', '07', '08', '09', '10', '11', '12', '13', '14', '15', '16',
  '17', '18', '19', '20', '21', '22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34',
  '35', '36', '37', '38', '97',
] as const;
export type StateCode = (typeof STATE_CODES)[number];

/** English names, also used to read Excel files. The web app has both languages. */
export const STATE_NAMES: Record<StateCode, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

/** State code, PAN, then three characters. */
const GSTIN_PATTERN = /^(\d{2})[A-Z]{5}\d{4}[A-Z][0-9A-Z]{3}$/;

export function stateOfGstin(gstin: string): StateCode | undefined {
  const code = GSTIN_PATTERN.exec(gstin)?.[1];
  return STATE_CODES.find((state) => state === code);
}

/** The income tax number (PAN) inside a GSTIN. All GSTINs of one company share it. */
export const panOfGstin = (gstin: string) => gstin.slice(2, 12);

export const isGstin = (text: string) => stateOfGstin(text) !== undefined;

/**
 * Compares the last character with the usual check-digit formula. We could not find the formula
 * in an official source, so a mismatch is only ever a warning, never a refusal.
 */
export function gstinCheckDigitFits(gstin: string): boolean {
  const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = digits.indexOf(gstin[i] ?? '') * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return digits[(36 - (sum % 36)) % 36] === gstin[14];
}
