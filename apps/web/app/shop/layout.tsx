import type { Metadata } from 'next';
import type { ReactNode } from 'react';

// No manifest: on the home screen, this page must open with the customer's own link.
export const metadata: Metadata = { title: 'Order', robots: { index: false }, manifest: null };

export default function ShopLayout({ children }: { children: ReactNode }) {
  return children;
}
