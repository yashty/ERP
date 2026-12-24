import { getTranslations } from 'next-intl/server';
import Link from 'next/link';
import { LanguagePicker } from '../components/language.tsx';

export default async function Home() {
  const t = await getTranslations('app');
  return (
    <main id="main" className="narrow">
      <h1>{t('name')}</h1>
      <p>{t('tagline')}</p>
      <div className="row">
        <Link className="button primary" href="/sign-in">
          {t('signIn')}
        </Link>
        <Link className="button" href="/sign-up">
          {t('signUp')}
        </Link>
        <LanguagePicker />
      </div>
    </main>
  );
}
