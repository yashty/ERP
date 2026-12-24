'use client';
import { type Permission, PERMISSIONS, type Role, ROLE_CODES, type RoleCode, withNeededPermissions } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField } from '../../../../components/form.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

type Split<P> = P extends `${infer Area}.${infer Action}` ? { area: Area; action: Action } : never;
const split = (permission: Permission) => {
  const [area, action] = permission.split('.');
  return { permission, area, action } as { permission: Permission } & Split<Permission>;
};
const RIGHTS = PERMISSIONS.map(split);
const AREAS = [...new Set(RIGHTS.map((right) => right.area))];
const EDITABLE = ROLE_CODES.filter((role) => role !== 'owner');

export default function RolesPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const { data, error, reload } = useLoad<Role[]>(`${path}/roles`);
  const [code, setCode] = useState<RoleCode>('manager');
  const [saved, setSaved] = useState(false);
  const role = data?.find((r) => r.code === code);
  return (
    <>
      <h1>{t('nav.roles')}</h1>
      <p>{t('rolesPage.help')}</p>
      <ErrorNote error={error} onRetry={reload} />
      <label className="row">
        {t('rolesPage.role')}
        <select
          value={code}
          onChange={(event) => {
            setCode(EDITABLE.find((r) => r === event.target.value) ?? 'manager');
            setSaved(false);
          }}
        >
          {EDITABLE.map((option) => (
            <option key={option} value={option}>
              {t(`roles.${option}`)}
            </option>
          ))}
        </select>
      </label>
      {role ? (
        <RoleForm
          key={`${role.code}-${role.rowVersion}`}
          role={role}
          onDone={() => {
            setSaved(true);
            reload();
          }}
        />
      ) : error ? null : (
        <Loading />
      )}
      <Done>{saved ? t('setup.saved') : undefined}</Done>
    </>
  );
}

function RoleForm({ role, onDone }: { role: Role; onDone: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const [chosen, setChosen] = useState(role.permissions);
  const manage = can('users.manage');
  const save = async () => {
    if (await run('PUT', `${path}/roles`, { ...role, permissions: chosen })) onDone();
  };
  return (
    <div className="stack">
      <div className="scroll">
        <table className="cards">
          <tbody>
            {AREAS.map((area) => (
              <tr key={area}>
                <th scope="row">{t(`rolesPage.areas.${area}`)}</th>
                <td>
                  <div className="row">
                    {RIGHTS.filter((right) => right.area === area && right.permission !== 'users.manage').map(({ permission, action }) => (
                      <CheckField
                        key={permission}
                        label={t(`rolesPage.actions.${action}`)}
                        checked={chosen.includes(permission)}
                        disabled={!manage}
                        onCheck={(on) =>
                          setChosen(withNeededPermissions(on ? [...chosen, permission] : chosen.filter((p) => p !== permission)))
                        }
                      />
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ErrorNote error={error} />
      {manage ? (
        <div>
          <button type="button" className="primary" disabled={busy} onClick={() => void save()}>
            {t('app.save')}
          </button>
        </div>
      ) : null}
    </div>
  );
}
