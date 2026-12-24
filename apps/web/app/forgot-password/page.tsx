'use client';
import { Suspense } from 'react';
import { EmailLinkForm } from '../../components/email-link-form.tsx';

export default function Page() {
  return (
    <Suspense>
      <EmailLinkForm kind="forgot-password" />
    </Suspense>
  );
}
