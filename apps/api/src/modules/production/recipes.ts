import { type Recipe, type RecipeInput, type RecipeKind, type RecipeQuery, type RecipeRole, type RecipeRow, type RecipeUpdate } from '@erp/shared';
import { v7 as uuidv7 } from 'uuid';
import { type Ctx, invalid } from '../../kernel/context.ts';
import { isUniqueViolation } from '../../kernel/db.ts';
import { likeText, PAGE, pageOf, plain } from '../../kernel/documents.ts';
import { AppError, notFound } from '../../kernel/errors.ts';
import { readItemLines, stale } from '../masters/index.ts';
import { assertOn } from './settings.ts';

/** A recipe is never changed: another quantity or material makes a new version, and old work keeps its own. */

const nameTaken = (name: string) => new AppError('name_taken', 'There is a recipe with this name', [{ path: 'name', message: name }]);

async function addVersion(ctx: Ctx, recipeId: string, versionNo: number, input: RecipeInput): Promise<void> {
  const { tx, tenantId, actor } = ctx;
  const main = (await readItemLines(ctx, [input], { stocked: true }))[0];
  const lines = await readItemLines(ctx, input.lines, { stocked: true });
  if (!main) throw invalid('itemId', 'Choose an item');
  const id = uuidv7();
  await tx.recipeVersion.create({
    data: {
      id, tenantId, recipeId, versionNo, unitId: main.unitId, unitQuantity: main.unitQuantity, quantity: main.quantity,
      workRate: input.kind === 'make' ? input.workRate : null, notes: input.notes, createdBy: actor.userId,
    },
  });
  await tx.recipeLine.createMany({
    data: lines.map((line, index) => {
      const { role, waste, rate, share } = input.lines[index] ?? invalidLine();
      return {
        tenantId, versionId: id, lineNo: index + 1, role, itemId: line.item.id, unitId: line.unitId, unitQuantity: line.unitQuantity,
        quantity: line.quantity,
        waste: role === 'material' ? waste : '0',
        rate: role === 'byproduct' ? rate : null,
        share: role === 'part' ? share : null,
      };
    }),
  });
}
const invalidLine = (): never => {
  throw new Error('Line lost');
};

export async function createRecipe(ctx: Ctx, input: RecipeInput): Promise<{ id: string }> {
  const { tx, tenantId, actor } = ctx;
  await assertOn(ctx);
  const id = uuidv7();
  try {
    // Checked here so that a wrong item is a clear message and not a broken reference.
    await readItemLines(ctx, [input], { stocked: true });
    await tx.recipe.create({ data: { id, tenantId, kind: input.kind, itemId: input.itemId, name: input.name, createdBy: actor.userId } });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken(input.name);
    throw error;
  }
  await addVersion(ctx, id, 1, input);
  return { id };
}

/** What makes two versions different, whatever way the numbers are written. */
const contentOf = (recipe: Pick<RecipeInput, 'unitId' | 'quantity' | 'workRate' | 'notes' | 'lines'>) => {
  const number = (text: string | null) => (text === null ? null : Number(text));
  return JSON.stringify([
    recipe.unitId, number(recipe.quantity), number(recipe.workRate), recipe.notes,
    recipe.lines.map((line) => [line.role, line.itemId, line.unitId, number(line.quantity), number(line.waste), number(line.rate), number(line.share)]),
  ]);
};

export async function updateRecipe(ctx: Ctx, id: string, { isActive, rowVersion, ...input }: RecipeUpdate): Promise<void> {
  const { tx, tenantId } = ctx;
  await assertOn(ctx);
  // Two people changing it take turns, so each version number is used once.
  await tx.$queryRaw`SELECT 1 FROM recipe WHERE tenant_id = ${tenantId}::uuid AND id = ${id}::uuid FOR UPDATE`;
  const recipe = await tx.recipe.findUnique({ where: { tenantId_id: { tenantId, id } } });
  if (!recipe) throw notFound();
  if (recipe.rowVersion !== rowVersion) throw stale();
  if (recipe.kind !== input.kind || recipe.itemId !== input.itemId) throw invalid('itemId', 'Make a new recipe for another item');
  const version = await readVersion(ctx, id, recipe.versionNo);
  const isNew = contentOf(input) !== contentOf({
    unitId: version.unitId,
    quantity: plain(version.unitQuantity),
    workRate: version.workRate && plain(version.workRate),
    notes: version.notes,
    lines: version.recipeLine_version.map((line) => ({
      role: line.role as RecipeRole, itemId: line.itemId, unitId: line.unitId, quantity: plain(line.unitQuantity), waste: plain(line.waste),
      rate: line.rate && plain(line.rate), share: line.share && plain(line.share),
    })),
  });
  if (isNew) await addVersion(ctx, id, recipe.versionNo + 1, input);
  try {
    await tx.recipe.update({
      where: { tenantId_id: { tenantId, id } },
      data: { name: input.name, isActive, versionNo: recipe.versionNo + (isNew ? 1 : 0), rowVersion: { increment: 1 } },
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken(input.name);
    throw error;
  }
}

const lineOrder = { lineNo: 'asc' } as const;
export async function readVersion({ tx, tenantId }: Ctx, recipeId: string, versionNo: number) {
  const version = await tx.recipeVersion.findUnique({
    where: { tenantId_recipeId_versionNo: { tenantId, recipeId, versionNo } },
    include: { unit: true, recipeLine_version: { include: { item: { include: { unit: true } }, unit: true }, orderBy: lineOrder } },
  });
  if (!version) throw notFound();
  return version;
}
export type Version = Awaited<ReturnType<typeof readVersion>>;

/** The newest version of a recipe that is in use. */
export async function currentRecipe(ctx: Ctx, recipeId: string) {
  const { tx, tenantId } = ctx;
  const recipe = await tx.recipe.findFirst({ where: { tenantId, id: recipeId, isActive: true }, include: { item: { include: { unit: true } } } });
  if (!recipe) throw invalid('recipeId', 'Choose a recipe');
  return { ...recipe, version: await readVersion(ctx, recipe.id, recipe.versionNo) };
}

export async function listRecipes({ tx, tenantId }: Ctx, { q, kind, show, after }: RecipeQuery): Promise<{ items: RecipeRow[]; nextAfter: string | null }> {
  const rows = await tx.$queryRaw<RecipeRow[]>`
    SELECT r.id, r.name, r.kind, r.item_id AS "itemId", i.name AS item, r.version_no AS version, r.is_active AS "isActive"
    FROM recipe r JOIN item i ON i.tenant_id = r.tenant_id AND i.id = r.item_id
    WHERE r.tenant_id = ${tenantId}::uuid AND (${kind ?? null}::text IS NULL OR r.kind = ${kind ?? null}::text)
      AND (${show} = 'all' OR r.is_active) AND (${q} = '' OR r.name ILIKE ${likeText(q)} OR i.name ILIKE ${likeText(q)})
    ORDER BY lower(r.name) LIMIT ${PAGE + 1} OFFSET ${Number(after ?? 0)}`;
  return pageOf(rows, after);
}

export async function getRecipe(ctx: Ctx, id: string, versionNo?: number): Promise<Recipe> {
  const { tx, tenantId, permissions } = ctx;
  const recipe = await tx.recipe.findUnique({
    where: { tenantId_id: { tenantId, id } },
    include: { item: true, recipeVersion_recipe: { orderBy: { versionNo: 'desc' } } },
  });
  if (!recipe) throw notFound();
  const version = await readVersion(ctx, id, versionNo ?? recipe.versionNo);
  const people = await tx.appUser.findMany({ where: { id: { in: recipe.recipeVersion_recipe.map((v) => v.createdBy) } } });
  // Whoever writes recipes must see what they wrote.
  const sees = permissions.has('costs.view') || permissions.has('production.recipes');
  return {
    id,
    name: recipe.name,
    kind: recipe.kind as RecipeKind,
    itemId: recipe.itemId,
    item: recipe.item.name,
    version: recipe.versionNo,
    isActive: recipe.isActive,
    rowVersion: recipe.rowVersion,
    versions: recipe.recipeVersion_recipe.map((v) => ({
      number: v.versionNo, at: v.createdAt.toISOString(), by: people.find((person) => person.id === v.createdBy)?.name ?? '',
    })),
    shown: version.versionNo,
    unitId: version.unitId,
    unit: version.unit.code,
    quantity: plain(version.unitQuantity),
    workRate: sees && version.workRate ? plain(version.workRate) : null,
    notes: version.notes,
    lines: version.recipeLine_version.map((line) => ({
      id: line.id,
      role: line.role as RecipeRole,
      itemId: line.itemId,
      item: line.item.name,
      unitId: line.unitId,
      unit: line.unit.code,
      quantity: plain(line.unitQuantity),
      waste: plain(line.waste),
      rate: sees && line.rate ? plain(line.rate) : null,
      share: sees && line.share ? plain(line.share) : null,
    })),
  };
}
