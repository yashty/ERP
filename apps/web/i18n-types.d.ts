import type messages from './messages/en.json';

/** Makes TypeScript refuse a message key that does not exist. */
declare module 'next-intl' {
  interface AppConfig {
    Messages: typeof messages;
  }
}
