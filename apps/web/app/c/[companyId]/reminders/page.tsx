'use client';
import { type ReminderList, type ReminderSetting, reminderSettingInputSchema } from '@erp/shared';
import { useTranslations } from 'next-intl';
import { type FormEvent, useState } from 'react';
import { useCompany } from '../../../../components/company.tsx';
import { CheckField, SelectField, TextField, useForm } from '../../../../components/form.tsx';
import { ReminderRows } from '../../../../components/reminders.tsx';
import { Done, ErrorNote, Loading } from '../../../../components/ui.tsx';
import { useChange, useLoad } from '../../../../lib/hooks.ts';

export default function RemindersPage() {
  const t = useTranslations();
  const { path } = useCompany();
  const setting = useLoad<ReminderSetting>(`${path}/reminder-settings`);
  const sent = useLoad<ReminderList>(`${path}/reminders`);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <h1>{t('nav.reminders')}</h1>
      <Done>{saved ? t('setup.saved') : null}</Done>
      <ErrorNote error={setting.error} onRetry={setting.reload} />
      {setting.data ? (
        <SettingForm
          key={setting.data.rowVersion}
          setting={setting.data}
          onSaved={() => {
            setSaved(true);
            setting.reload();
          }}
        />
      ) : setting.error ? null : (
        <Loading />
      )}
      <h2>{t('reminders.latest')}</h2>
      <ErrorNote error={sent.error} onRetry={sent.reload} />
      {sent.data ? <ReminderRows rows={sent.data} named /> : null}
    </>
  );
}

const count = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : -1);

function SettingForm({ setting, onSaved }: { setting: ReminderSetting; onSaved: () => void }) {
  const t = useTranslations();
  const { path, can } = useCompany();
  const { busy, error, run } = useChange();
  const { whatsapp, rowVersion, ...start } = setting;
  const { values, set, wrong, check } = useForm({ ...start, afterDays: String(start.afterDays), everyDays: String(start.everyDays) });
  const manage = can('reminders.manage');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const input = { ...values, afterDays: count(values.afterDays), everyDays: count(values.everyDays), rowVersion };
    if (!check(reminderSettingInputSchema, input)) return;
    if (await run('PUT', `${path}/reminder-settings`, input)) onSaved();
  };
  return (
    <form className="panel stack" noValidate onSubmit={(event) => void submit(event)}>
      <p className="muted">{t('reminders.help')}</p>
      <fieldset className="bare" disabled={!manage}>
        <CheckField label={t('reminders.enable')} checked={values.isEnabled} onCheck={(isEnabled) => set({ isEnabled })} />
        <div className="stack tight">
          <CheckField label={t('reminders.byEmail')} checked={values.byEmail} onCheck={(byEmail) => set({ byEmail })} />
          <CheckField label={t('reminders.byWhatsapp')} checked={values.byWhatsapp} disabled={!whatsapp && !values.byWhatsapp} onCheck={(byWhatsapp) => set({ byWhatsapp, byEmail: values.byEmail })} />
          <p className="small muted">{whatsapp ? t('reminders.whatsappUsed', whatsapp) : t('reminders.whatsappOff')}</p>
          {wrong.has('byEmail') ? <p className="hint-error">{t('reminders.chooseWay')}</p> : null}
        </div>
        <div className="grid2">
          <TextField name="afterDays" inputMode="numeric" value={values.afterDays} wrong={wrong.has('afterDays')} onText={(afterDays) => set({ afterDays })} />
          <TextField name="everyDays" inputMode="numeric" value={values.everyDays} wrong={wrong.has('everyDays')} onText={(everyDays) => set({ everyDays })} />
          <TextField name="minimum" inputMode="decimal" value={values.minimum} wrong={wrong.has('minimum')} onText={(minimum) => set({ minimum })} />
          <SelectField
            name="messageLanguage"
            value={values.language}
            options={[{ value: 'en', label: 'English' }, { value: 'hi', label: 'हिन्दी' }]}
            onPick={(language) => set({ language })}
          />
        </div>
        <p className="small muted">{t('reminders.consent')}</p>
      </fieldset>
      <ErrorNote error={error} />
      {manage ? (
        <div>
          <button type="submit" className="primary" disabled={busy}>
            {t('app.save')}
          </button>
        </div>
      ) : null}
    </form>
  );
}
