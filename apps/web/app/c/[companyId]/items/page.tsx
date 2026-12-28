'use client';
import type { Item, ItemGroup } from '@erp/shared';
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Suspense, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { ItemDialog } from '../../../../components/item-form.tsx';
import { MasterList, useOpenRecord } from '../../../../components/master-list.tsx';
import { useLoad } from '../../../../lib/hooks.ts';

export default function ItemsPage() {
  return (
    <Suspense>
      <Items />
    </Suspense>
  );
}

function Items() {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { open, show, close } = useOpenRecord();
  const groups = useLoad<ItemGroup[]>(`${path}/item-groups`);
  const [groupId, setGroupId] = useState('');
  const [saved, setSaved] = useState<string>();
  const [version, setVersion] = useState(0);
  return (
    <>
      <MasterList<Item>
        title={t('nav.items')}
        resource="items"
        {...(groupId ? { query: { groupId } } : {})}
        empty={t('items.empty')}
        saved={saved}
        version={version}
        onOpen={show}
        filters={
          groups.data?.length ? (
            <select aria-label={t('fields.group')} value={groupId} onChange={(event) => setGroupId(event.target.value)}>
              <option value="">{t('items.allGroups')}</option>
              {groups.data.map((group) => (
                <option key={group.id} value={group.id}>
                  {group.name}
                </option>
              ))}
            </select>
          ) : null
        }
        action={
          can('items.manage') ? (
            <button type="button" className="primary" onClick={() => show('new')}>
              <Plus aria-hidden className="size-4" />
              {t('items.add')}
            </button>
          ) : null
        }
        columns={[
          { label: t('fields.sku'), cell: (item) => item.sku },
          { label: t('fields.group'), cell: (item) => item.groupName },
          { label: t('fields.hsnCode'), cell: (item) => item.hsnCode },
          { label: t('fields.unit'), cell: (item) => item.unitCode },
          { label: t('fields.salePrice'), number: true, cell: (item) => item.salePrice },
        ]}
      />
      {open ? (
        <ItemDialog
          key={open}
          id={open === 'new' ? undefined : open}
          groups={groups.data ?? []}
          onClose={close}
          onDone={(name) => {
            close();
            setSaved(name);
            setVersion((v) => v + 1);
            groups.reload();
          }}
        />
      ) : null}
    </>
  );
}
