import {
  type Approval,
  APPROVAL_TRIGGERS,
  type ApprovalLimit,
  type ApprovalTrigger,
  type ApprovalType,
  Money,
  type Permission,
  type PostResult,
} from '@erp/shared';
import type { Actor, Tx } from './db.ts';
import { AppError, notFound } from './errors.ts';
import { membersWith, notify } from './notifications.ts';

/**
 * Maker-checker. A document that breaks a limit is not half-posted: the whole request is kept as
 * it was sent, and posted from that copy when a second person approves. It cannot be edited in
 * between, so what was approved is exactly what is posted.
 */

export interface CommandContext {
  tx: Tx;
  tenantId: string;
  /** Who prepared the document. After an approval this is not the person approving. */
  actor: Actor;
  permissions: ReadonlySet<Permission>;
}
export interface Command<T> {
  type: ApprovalType;
  /** Needed to post without asking. Someone who may only prepare the document lacks it. */
  postPermission: (input: T) => Permission;
  approvePermission: (input: T) => Permission;
  /** Rules that apply to this document, with the amount compared to the limit. */
  triggers: (input: T, ctx: CommandContext) => Promise<{ trigger: ApprovalTrigger; amount: string | null }[]>;
  summary: (input: T, ctx: CommandContext) => Promise<Partial<Approval['summary']>>;
  post: (input: T, ctx: CommandContext) => Promise<{ id: string; number: string | null }>;
}

const commands = new Map<string, Command<never>>();

export function defineCommand<T>(command: Command<T>): Command<T> {
  commands.set(command.type, command);
  return command;
}

export async function listLimits(tx: Tx, tenantId: string): Promise<ApprovalLimit[]> {
  const rows = new Map((await tx.approvalLimit.findMany({ where: { tenantId } })).map((row) => [row.trigger, row]));
  return (Object.keys(APPROVAL_TRIGGERS) as ApprovalTrigger[]).map((trigger) => {
    const row = rows.get(trigger);
    return {
      trigger,
      enabled: row?.enabled ?? true,
      threshold: row ? (row.threshold?.toFixed(2) ?? null) : APPROVAL_TRIGGERS[trigger],
      rowVersion: row?.rowVersion ?? 0,
    };
  });
}

export async function updateLimit(
  tx: Tx,
  tenantId: string,
  actor: Actor,
  { trigger, ...input }: ApprovalLimit,
): Promise<ApprovalLimit> {
  if ((APPROVAL_TRIGGERS[trigger] === null) !== (input.threshold === null)) {
    throw new AppError('validation_failed', 'This rule does not fit', [{ path: 'threshold', message: 'Not valid' }]);
  }
  const { rowVersion, ...data } = input;
  if (rowVersion === 0) {
    // A second person doing this at the same time gets the "changed first" error.
    await tx.approvalLimit.create({ data: { tenantId, trigger, ...data, createdBy: actor.userId } });
  } else {
    const { count } = await tx.approvalLimit.updateMany({
      where: { tenantId, trigger, rowVersion },
      data: { ...data, rowVersion: { increment: 1 } },
    });
    if (count === 0) throw new AppError('stale_version', 'Someone else changed this. Reload first.');
  }
  const limit = (await listLimits(tx, tenantId)).find((l) => l.trigger === trigger);
  if (!limit) throw notFound();
  return limit;
}

/** Posts the document, or keeps it for a second person. */
export async function submit<T extends object>(
  command: Command<T>,
  input: T,
  ctx: CommandContext,
): Promise<PostResult> {
  const { tx, tenantId, actor, permissions } = ctx;
  const mayPost = permissions.has(command.postPermission(input));
  const limits = new Map((await listLimits(tx, tenantId)).map((limit) => [limit.trigger, limit]));
  const broken = (await command.triggers(input, ctx))
    .filter(({ trigger, amount }) => {
      const limit = limits.get(trigger);
      if (!limit?.enabled) return false;
      return !limit.threshold || !amount || Money.of(amount).compare(Money.of(limit.threshold)) > 0;
    })
    .map(({ trigger }) => trigger);
  const permission = broken.length > 0 ? command.approvePermission(input) : command.postPermission(input);
  const approvers = broken.length > 0 || !mayPost ? await membersWith(tx, permission, actor.userId) : [];
  // With nobody else to ask, someone who may post is not blocked. This is what a one-person company needs.
  if (mayPost && (broken.length === 0 || approvers.length === 0)) {
    return { status: 'posted', ...(await command.post(input, ctx)) };
  }
  if (approvers.length === 0) throw new AppError('forbidden', 'Nobody can approve this');

  // Post it and undo it, so mistakes are found now and not by the approver.
  await tx.$executeRaw`SAVEPOINT rehearsal`;
  await command.post(input, ctx);
  await tx.$executeRaw`SET CONSTRAINTS ALL IMMEDIATE`;
  await tx.$executeRaw`ROLLBACK TO SAVEPOINT rehearsal`;
  await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;

  const summary = await command.summary(input, ctx);
  const request = await tx.approvalRequest.create({
    data: {
      tenantId,
      type: command.type,
      payload: input,
      summary,
      reasons: mayPost ? broken : [...broken, 'no_right'],
      permission,
      createdBy: actor.userId,
    },
  });
  await notify(tx, tenantId, approvers, 'approval_requested', {
    documentType: command.type,
    name: summary.name ?? null,
    amount: summary.amount ?? null,
  });
  return { status: 'waiting', approvalId: request.id };
}

export async function listApprovals(
  { tx, tenantId, actor, permissions }: CommandContext,
  query: { status: 'waiting' | 'decided' },
): Promise<Approval[]> {
  const all = permissions.has('approvals.view');
  const rows = await tx.approvalRequest.findMany({
    where: {
      tenantId,
      status: query.status === 'waiting' ? 'waiting' : { not: 'waiting' },
      // Everyone can follow their own requests, and see what is waiting for them.
      ...(all ? {} : { OR: [{ createdBy: actor.userId }, { permission: { in: [...permissions] } }] }),
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const people = await tx.appUser.findMany({
    where: { id: { in: rows.flatMap((row) => [row.createdBy, ...(row.decidedBy ? [row.decidedBy] : [])]) } },
  });
  const names = new Map(people.map((person) => [person.id, person.name]));
  return rows.map((row) => {
    const waiting = row.status === 'waiting';
    const own = row.createdBy === actor.userId;
    return {
      id: row.id,
      type: row.type as ApprovalType,
      summary: { amount: null, date: null, name: null, text: null, ...(row.summary as object) },
      reasons: row.reasons as Approval['reasons'],
      status: row.status as Approval['status'],
      requestedBy: names.get(row.createdBy) ?? '',
      requestedAt: row.createdAt.toISOString(),
      decidedBy: row.decidedBy ? (names.get(row.decidedBy) ?? '') : null,
      note: row.note,
      canDecide: waiting && !own && permissions.has(row.permission as Permission),
      canWithdraw: waiting && own,
    };
  });
}

export async function decide(
  ctx: CommandContext,
  id: string,
  { decision, note }: { decision: 'approve' | 'reject' | 'withdraw'; note: string | null },
): Promise<{ documentId: string | null }> {
  const { tx, tenantId, actor, permissions } = ctx;
  await tx.$queryRaw`SELECT 1 FROM approval_request WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const request = await tx.approvalRequest.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!request) throw notFound();
  const own = request.createdBy === actor.userId;
  if (decision === 'withdraw' ? !own : !permissions.has(request.permission as Permission)) {
    // Do not reveal requests this person could not have seen in the list.
    throw own || permissions.has('approvals.view') ? new AppError('forbidden', 'Your role does not allow this') : notFound();
  }
  if (decision !== 'withdraw' && own) throw new AppError('own_request', 'Someone else must decide this');
  if (request.status !== 'waiting') throw new AppError('already_decided', 'This was already decided');

  let documentId: string | null = null;
  if (decision === 'approve') {
    const command = commands.get(request.type);
    if (!command) throw new Error(`No command for ${request.type}`);
    const posted = await command.post(request.payload as never, { ...ctx, actor: { userId: request.createdBy } });
    documentId = posted.id;
  }
  await tx.approvalRequest.update({
    where: { tenantId_id: { tenantId, id } },
    data: {
      status: decision === 'approve' ? 'approved' : decision === 'reject' ? 'rejected' : 'withdrawn',
      decidedBy: actor.userId,
      decidedAt: new Date(),
      note,
      documentId,
    },
  });
  if (decision !== 'withdraw') {
    const { name, amount } = request.summary as { name?: string; amount?: string };
    await notify(tx, tenantId, [request.createdBy], decision === 'approve' ? 'approval_approved' : 'approval_rejected', {
      documentType: request.type,
      name: name ?? null,
      amount: amount ?? null,
    });
  }
  return { documentId };
}
