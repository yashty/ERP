'use client';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { useCompany } from '../../../components/company.tsx';

export default function CompanyRoot() {
  const router = useRouter();
  const { company } = useCompany();
  useEffect(() => router.replace(`/c/${company.id}/home`), [router, company.id]);
  return null;
}
