import type { DocumentFileList } from '@erp/shared';
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { asBuffer } from '../excel-helpers.ts';
import { addMember, type Person, Seller } from '../helpers.ts';

/** PDFs and photos kept with a document. */

const PDF = Buffer.from('%PDF-1.4 the supplier bill');

describe('files kept with a document', () => {
  let seller: Seller;
  let order: string;
  let clerk: Person;
  const files = () => seller.company.get<DocumentFileList>(`files/purchase_order/${order}`);
  const add = (name: string, data: Buffer, who: Person = seller.company.owner, id = order) =>
    who.send('post', `/companies/${seller.company.id}/files/purchase_order/${id}?name=${encodeURIComponent(name)}`, undefined, randomUUID())
      .set('Content-Type', 'application/pdf').send(data);
  beforeAll(async () => {
    seller = await Seller.create();
    const { company } = seller;
    const tea = await seller.goods('Tea', '100', '50');
    const supplier = await company.party('Bharat Mills', 'supplier', {});
    ({ id: order } = await company.send<{ id: string }>('post', 'purchase-orders', {
      date: Seller.TODAY, partyId: supplier, warehouseId: seller.warehouse, expectedDate: null, notes: null,
      lines: [{ itemId: tea.itemId, unitId: tea.unitId, quantity: '1', price: '50' }],
    }));
    clerk = await addMember(company.owner, company.id, ['sales']);
  });

  it('keeps, gives back and removes a file', async () => {
    const { company } = seller;
    const added = await add('bills/May: 1.pdf', PDF);
    expect(added.status).toBe(201);
    const [file] = await files();
    expect(file).toMatchObject({ name: 'bills May  1.pdf', size: PDF.length });
    const got = await company.owner.get(`/companies/${company.id}/file-contents/${file?.id}`).buffer(true).parse(asBuffer).expect(200);
    expect(got.body).toEqual(PDF);
    expect(got.headers['content-disposition']).toContain('attachment');
    await company.send('delete', `file-contents/${file?.id}`);
    expect(await files()).toEqual([]);
    await company.owner.get(`/companies/${company.id}/file-contents/${file?.id}`).expect(404);
  });

  it('takes only PDFs and photos, for documents that exist, from people who may see them', async () => {
    expect((await add('a.exe', Buffer.from('MZ not a document'))).body).toMatchObject({ error: { code: 'file_not_document' } });
    expect((await add('a.pdf', PDF, seller.company.owner, seller.warehouse)).status).toBe(404);
    expect((await add('a.pdf', PDF, clerk)).status).toBe(403);
    for (let n = 0; n < 10; n++) expect((await add(`${n}.pdf`, PDF)).status).toBe(201);
    expect((await add('11.pdf', PDF)).body).toMatchObject({ error: { code: 'too_many_files' } });
  });
});
