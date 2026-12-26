import type { Metadata } from 'next';
import type { ReactNode } from 'react';

export const metadata: Metadata = { title: 'Quote', robots: { index: false }, manifest: null };

export default function QuoteLayout({ children }: { children: ReactNode }) {
  return children;
}
