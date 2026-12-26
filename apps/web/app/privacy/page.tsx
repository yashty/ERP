import { PRIVACY_VERSION } from '@erp/shared';
import { getTranslations } from 'next-intl/server';

const PARTS = ['what', 'why', 'who', 'long', 'rights', 'contact'] as const;

/** A draft for a lawyer to complete; docs/privacy.md lists the open questions. */
export default async function PrivacyPage() {
  const t = await getTranslations('privacy');
  const contact = process.env.PRIVACY_CONTACT;
  return (
    <main id="main" className="narrow">
      <h1>{t('title')}</h1>
      {PRIVACY_VERSION.endsWith('draft') ? <p className="note strong">{t('draft')}</p> : null}
      {PARTS.map((part) => (
        <section key={part}>
          <h2>{t(`parts.${part}.title`)}</h2>
          <p>{t(`parts.${part}.text`)}</p>
        </section>
      ))}
      <p>{contact ?? t('noContact')}</p>
      <p className="small muted">{t('version', { version: PRIVACY_VERSION })}</p>
    </main>
  );
}
