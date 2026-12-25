/** Lets a phone put the program on its home screen, without the browser's address bar. */
export function GET(): Response {
  return Response.json(
    {
      name: 'ERP',
      short_name: 'ERP',
      start_url: '/companies',
      display: 'standalone',
      background_color: '#ffffff',
      theme_color: '#0b5c56',
      icons: [{ src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' }],
    },
    { headers: { 'Content-Type': 'application/manifest+json' } },
  );
}
