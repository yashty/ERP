import { cookies } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';

export default getRequestConfig(async () => {
  const locale = (await cookies()).get('locale')?.value === 'hi' ? 'hi' : 'en';
  const messages = (await import(`./messages/${locale}.json`)) as { default: Record<string, never> };
  return { locale, messages: messages.default, timeZone: 'Asia/Kolkata' };
});
