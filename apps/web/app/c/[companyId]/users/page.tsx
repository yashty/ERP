'use client';
import { type Invitation, type Member, ROLE_CODES, type RoleCode } from '@erp/shared';
import { useFormatter, useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { Dialog, Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

function RolePicker({ value, onChange }: { value: RoleCode[]; onChange: (roles: RoleCode[]) => void }) {
  const t = useTranslations();
  return (
    <fieldset>
      <legend>{t('users.roles')}</legend>
      {ROLE_CODES.map((role) => (
        <label key={role} className="check">
          <input
            type="checkbox"
            checked={value.includes(role)}
            onChange={(event) =>
              onChange(event.target.checked ? [...value, role] : value.filter((r) => r !== role))
            }
          />
          {t(`roles.${role}`)}
        </label>
      ))}
    </fieldset>
  );
}

export default function UsersPage() {
  const t = useTranslations();
  const format = useFormatter();
  const { path, can } = useCompany();
  const members = useLoad<Member[]>(`${path}/members`);
  const invitations = useLoad<Invitation[]>(`${path}/invitations`);
  const [open, setOpen] = useState<
    { kind: 'invite' } | { kind: 'roles' | 'remove'; member: Member }
  >();
  const [message, setMessage] = useState('');
  const cancel = useChange();
  const manage = can('users.manage');

  const finish = (text: string) => {
    setOpen(undefined);
    setMessage(text);
    members.reload();
    invitations.reload();
  };
  const cancelInvitation = async (id: string) => {
    if (await cancel.run('DELETE', `${path}/invitations/${id}`)) invitations.reload();
  };

  if (members.error) return <ErrorNote error={members.error} onRetry={members.reload} />;
  if (!members.data) return <Loading />;
  return (
    <>
      <div className="row between">
        <h1>{t('users.title')}</h1>
        {manage ? (
          <button type="button" className="primary" onClick={() => setOpen({ kind: 'invite' })}>
            {t('users.invite')}
          </button>
        ) : null}
      </div>
      <Done>{message}</Done>
      <div className="scroll">
        <table className="cards">
          <thead>
            <tr>
              <th>{t('users.name')}</th>
              <th>{t('users.email')}</th>
              <th>{t('users.roles')}</th>
              {manage ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {members.data.map((member) => (
              <tr key={member.id}>
                <td data-label={t('users.name')}>
                  <span>
                    {member.name} {member.isYou ? <span className="muted">({t('users.you')})</span> : null}
                  </span>
                </td>
                <td data-label={t('users.email')}>{member.email}</td>
                <td data-label={t('users.roles')}>
                  {member.roles.map((role) => t(`roles.${role}`)).join(', ')}
                </td>
                {manage ? (
                  <td>
                    <div className="row">
                      <button type="button" onClick={() => setOpen({ kind: 'roles', member })}>
                        {t('users.changeRoles')}
                      </button>
                      <button
                        type="button"
                        className="danger"
                        onClick={() => setOpen({ kind: 'remove', member })}
                      >
                        {t('users.remove')}
                      </button>
                    </div>
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <ErrorNote error={invitations.error ?? cancel.error} />
      {invitations.data?.length ? (
        <>
          <h2>{t('users.pending')}</h2>
          <ul className="list">
            {invitations.data.map((invitation) => (
              <li key={invitation.id} className="row between">
                <div>
                  <div>{invitation.email}</div>
                  <div className="small muted">
                    {invitation.roles.map((role) => t(`roles.${role}`)).join(', ')} ·{' '}
                    {invitation.expired
                      ? t('users.expired')
                      : t('users.expires', {
                          date: format.dateTime(new Date(invitation.expiresAt), { dateStyle: 'medium' }),
                        })}
                  </div>
                </div>
                {manage ? (
                  <button
                    type="button"
                    disabled={cancel.busy}
                    onClick={() => void cancelInvitation(invitation.id)}
                  >
                    {t('users.cancelInvite')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}

      {open?.kind === 'invite' ? (
        <InviteDialog
          onClose={() => setOpen(undefined)}
          onDone={(email) => finish(t('users.sent', { email }))}
        />
      ) : null}
      {open?.kind === 'roles' ? (
        <RolesDialog
          member={open.member}
          onClose={() => setOpen(undefined)}
          onDone={() => finish(t('users.saved'))}
        />
      ) : null}
      {open?.kind === 'remove' ? (
        <RemoveDialog
          member={open.member}
          onClose={() => setOpen(undefined)}
          onDone={() => finish(t('users.removed', { name: open.member.name }))}
        />
      ) : null}
    </>
  );
}

function InviteDialog({ onClose, onDone }: { onClose: () => void; onDone: (email: string) => void }) {
  const t = useTranslations('users');
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [email, setEmail] = useState('');
  const [roles, setRoles] = useState<RoleCode[]>([]);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const sent = await run<Invitation>('POST', `${path}/invitations`, { email, roles });
    if (sent) onDone(sent.email);
  };
  return (
    <Dialog title={t('invite')} onClose={onClose}>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <label className="field">
          {t('email')}
          <input
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <RolePicker value={roles} onChange={setRoles} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || roles.length === 0}>
          {t('sendInvite')}
        </button>
      </form>
    </Dialog>
  );
}

function RolesDialog(props: { member: Member; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const [roles, setRoles] = useState(props.member.roles);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await run('PUT', `${path}/members/${props.member.id}`, { roles })) props.onDone();
  };
  return (
    <Dialog title={`${t('users.changeRoles')}: ${props.member.name}`} onClose={props.onClose}>
      <form className="stack" onSubmit={(event) => void submit(event)}>
        <RolePicker value={roles} onChange={setRoles} />
        <ErrorNote error={error} />
        <button type="submit" className="primary" disabled={busy || roles.length === 0}>
          {t('app.save')}
        </button>
      </form>
    </Dialog>
  );
}

function RemoveDialog(props: { member: Member; onClose: () => void; onDone: () => void }) {
  const t = useTranslations();
  const { path } = useCompany();
  const { busy, error, run } = useChange();
  const remove = async () => {
    if (await run('DELETE', `${path}/members/${props.member.id}`)) props.onDone();
  };
  return (
    <Dialog title={t('users.remove')} onClose={props.onClose}>
      <div className="stack">
        <p>{t('users.removeConfirm', { name: props.member.name })}</p>
        <ErrorNote error={error} />
        <div className="row">
          <button type="button" className="danger" disabled={busy} onClick={() => void remove()}>
            {t('users.remove')}
          </button>
          <button type="button" onClick={props.onClose}>
            {t('app.cancel')}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
