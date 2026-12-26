import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const api = process.env.API_ORIGIN ?? 'http://localhost:4000';

const config: NextConfig = {
  // A self-contained server for the Docker image; `next start` does not support it.
  ...(process.env.NEXT_STANDALONE ? { output: 'standalone' } : {}),
  outputFileTracingRoot: new URL('../..', import.meta.url).pathname,
  transpilePackages: ['@erp/shared'],
  poweredByHeader: false,
  // The browser sees one origin, so the session cookie never crosses sites.
  rewrites: () => Promise.resolve([{ source: '/api/:path*', destination: `${api}/api/:path*` }]),
  headers: () =>
    Promise.resolve([
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(self), microphone=(), geolocation=()' },
          { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
        ],
      },
    ]),
};

export default createNextIntlPlugin('./i18n.ts')(config);
