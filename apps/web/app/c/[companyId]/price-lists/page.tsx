'use client';
import { createPriceListSchema, type Item, type PriceList, type PriceListLine, setPriceSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, TextField } from '../../../../components/form.tsx';
import { SuggestBox } from '../../../../components/search.tsx';
import { SimpleSetup } from '../../../../components/simple-setup.tsx';
import { Dialog, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { api } from '../../../../lib/api.ts';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function PriceListsPage() {
  const t = useTranslations();
  const [open, setOpen] = useState<PriceList>();
  return (
    <>
      <SimpleSetup<PriceList, { name: string; isActive: boolean }>
        title={t('nav.priceLists')}
        help={t('setup.noPriceLists')}
        resource="price-lists"
        addLabel={t('setup.addPriceList')}
        schema={createPriceListSchema}
        columns={[]}
        tags={(list) => (list.isActive ? null : <span className="tag">{t('masters.off')}</span>)}
        extra={(list) => (
          <button type="button" aria-label={t('setup.pricesOf', { name: list.name })} onClick={() => setOpen(list)}>
            {t('setup.prices')}
          </button>
        )}
        start={(list) => ({ name: list?.name ?? '', isActive: list?.isActive ?? true })}
        fields={({ values, set, wrong }, list) => (
          <>
            <TextField name="name" value={values.name} wrong={wrong.has('name')} onText={(name) => set({ name })} />
            {list ? <CheckField label={t('masters.isActive')} checked={values.isActive} onCheck={(isActive) => set({ isActive })} /> : null}
          </>
        )}
      />
      {open ? <Prices list={open} onClose={() => setOpen(undefined)} /> : null}
    </>
  );
}

function Prices({ list, onClose }: { list: PriceList; onClose: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const manage = can('items.manage');
  const base = `${path}/price-lists/${list.id}/prices`;
  const { data, error, reload } = useLoad<PriceListLine[]>(base);
  const change = useChange();
  const [picked, setPicked] = useState<{ id: string; name: string }>();
  const [price, setPrice] = useState('');
  const [wrong, setWrong] = useState(false);
  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!picked) return;
    if (!setPriceSchema.safeParse({ price }).success) {
      setWrong(true);
      return;
    }
    if (await change.run('PUT', `${base}/${picked.id}`, { price })) {
      setPicked(undefined);
      setPrice('');
      reload();
    }
  };
  const find = async (q: string) => {
    const page = await api<{ items: Item[] }>(`${path}/items?${new URLSearchParams({ q, limit: '8' })}`);
    return page.items.map((item) => ({ kind: 'item' as const, id: item.id, name: item.name, detail: item.sku }));
  };
  return (
    <Dialog wide title={t('setup.pricesOf', { name: list.name })} onClose={onClose}>
      <div className="stack">
        {manage ? (
          picked ? (
            <form className="stack" onSubmit={(event) => void save(event)}>
              <strong>{picked.name}</strong>
              <TextField
                autoFocus
                name="price"
                inputMode="decimal"
                value={price}
                wrong={wrong}
                onText={(text) => {
                  setPrice(text);
                  setWrong(false);
                }}
              />
              <div className="row">
                <button type="submit" className="primary" disabled={change.busy}>
                  {t('app.save')}
                </button>
                <button type="button" onClick={() => setPicked(undefined)}>
                  {t('app.cancel')}
                </button>
              </div>
            </form>
          ) : (
            <SuggestBox label={t('setup.findItem')} find={find} onPick={setPicked} />
          )
        ) : null}
        <ErrorNote error={change.error} />
        <ErrorNote error={error} onRetry={reload} />
        {!data ? (
          error ? null : (
            <Loading />
          )
        ) : data.length === 0 ? (
          <p className="muted">{t('setup.noPrices')}</p>
        ) : (
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>{t('setup.item')}</th>
                  <th className="num">{t('setup.standard')}</th>
                  <th className="num">{t('fields.price')}</th>
                  {manage ? <th /> : null}
                </tr>
              </thead>
              <tbody>
                {data.map((line) => (
                  <tr key={line.itemId}>
                    <td>
                      {manage ? (
                        <button
                          type="button"
                          className="link"
                          onClick={() => {
                            setPicked({ id: line.itemId, name: line.itemName });
                            setPrice(line.price);
                          }}
                        >
                          {line.itemName}
                        </button>
                      ) : (
                        line.itemName
                      )}
                    </td>
                    <td className="num">{line.standardPrice ?? '–'}</td>
                    <td className="num">{line.price}</td>
                    {manage ? (
                      <td>
                        <button
                          type="button"
                          className="link"
                          onClick={() => void change.run('DELETE', `${base}/${line.itemId}`).then((ok) => ok && reload())}
                        >
                          {t('masters.remove')}
                        </button>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Dialog>
  );
}
