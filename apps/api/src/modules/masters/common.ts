import type { Permission } from '@erp/shared';
import type { Prisma } from '../../kernel/db.ts';
import { AppError } from '../../kernel/errors.ts';

export type Permissions = ReadonlySet<Permission>;

export function requirePermission(permissions: Permissions, needed: Permission): void {
  if (!permissions.has(needed)) throw new AppError('forbidden', 'Your role does not allow this');
}

export const stale = () => new AppError('stale_version', 'Someone else changed this. Reload first.');

/** At least 2 decimals, and up to 4 when the price has them. */
export function priceText(value: Prisma.Decimal | null): string | null {
  return value === null ? null : value.toFixed(Math.max(2, value.decimalPlaces()));
}

/** Every word must appear somewhere. */
export const words = (q: string) => q.split(/\s+/).filter(Boolean);
export const like = (word: string) =>
  ({ contains: word.replaceAll(/[\\%_]/g, '\\$&'), mode: 'insensitive' }) as const;

export const activeFilter = (status: 'active' | 'inactive' | 'all') =>
  status === 'all' ? {} : { isActive: status === 'active' };

export function pageOf<T extends { id: string }>(rows: T[], limit: number) {
  const items = rows.slice(0, limit);
  return { items, nextAfter: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
}
