/** Small helpers for printed pages. */
export const escape = (text: string) => text.replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const rupees = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
/** Takes the text itself, so no digits are lost on the way through a number. */
export const showAmount = (amount: string) => rupees.format(amount as unknown as number);
export const printDay = (date: string) => date.split('-').reverse().join('-');
