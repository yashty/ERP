'use client';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { NAV, useCompany } from '../../../components/company.tsx';

/** Opens the first screen this person may use. The Home screen arrives in Phase 6. */
export default function CompanyHome() {
  const t = useTranslations('nav');
  const router = useRouter();
  const { company, can } = useCompany();
  const first = NAV.flatMap(({ pages }) => [...pages]).find((page) => page.permission === null || can(page.permission))?.key;
  useEffect(() => {
    if (first) router.replace(`/c/${company.id}/${first}`);
  }, [first, router, company.id]);
  return first ? null : <p>{t('none')}</p>;
}
