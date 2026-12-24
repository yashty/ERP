import type { Permission } from '@erp/shared';
import type { CommandContext } from '../../kernel/approvals.ts';
import { AppError } from '../../kernel/errors.ts';

/** What every accounting command needs: the transaction, the company, the person and their rights. */
export type Ctx = CommandContext;

export function need(ctx: Ctx, ...anyOf: Permission[]): void {
  if (!anyOf.some((permission) => ctx.permissions.has(permission))) {
    throw new AppError('forbidden', 'Your role does not allow this');
  }
}

export const invalid = (path: string, message: string) =>
  new AppError('validation_failed', message, [{ path, message }]);

/** Dates are stored without a time. */
export const toDate = (date: string) => new Date(`${date}T00:00:00Z`);
export const fromDate = (date: Date) => date.toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  const value = toDate(date);
  value.setUTCDate(value.getUTCDate() + days);
  return fromDate(value);
}
