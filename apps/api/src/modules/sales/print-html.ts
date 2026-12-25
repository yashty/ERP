/** Small helpers for printed pages. */
export const escape = (text: string) => text.replaceAll(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export { printDay, showAmount } from '../../kernel/show.ts';
