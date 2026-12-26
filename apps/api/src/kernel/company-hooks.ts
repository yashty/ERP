import type { Actor, Tx } from './db.ts';

type Hook = (tx: Tx, tenantId: string, actor: Actor) => Promise<void>;
const hooks: Hook[] = [];

/**
 * Lets a module add its starting data in the transaction that creates a company. The identity
 * module may not depend on business modules, so they register here instead.
 */
export function onCompanyCreated(hook: Hook): void {
  hooks.push(hook);
}

export async function runCompanyHooks(tx: Tx, tenantId: string, actor: Actor): Promise<void> {
  for (const hook of hooks) await hook(tx, tenantId, actor);
}
