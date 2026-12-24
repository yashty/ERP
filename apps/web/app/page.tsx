import { getLocale, getTranslations } from 'next-intl/server';
import { LanguagePicker } from '../components/language.tsx';
import { signInUrl } from '../lib/api.ts';

export default async function Home({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const t = await getTranslations();
  const locale = await getLocale();
  const failed = (await searchParams).error !== undefined;
  return (
    <main id="main" className="narrow">
      <h1>{t('app.name')}</h1>
      <p>{t('app.tagline')}</p>
      {failed ? (
        <div className="note error" role="alert">
          {t('errors.sign_in_failed')}
        </div>
      ) : null}
      {/* Plain links: these leave the app for the sign-in server. */}
      <div className="row">
        <a className="button primary" href={signInUrl('/companies', { locale })}>
          {t('app.signIn')}
        </a>
        <a className="button" href={signInUrl('/companies', { locale, signUp: true })}>
          {t('app.signUp')}
        </a>
        <LanguagePicker />
      </div>
    </main>
  );
}
