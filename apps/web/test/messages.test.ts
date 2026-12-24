import { ERROR_CODES } from '@erp/shared';
import { describe, expect, it } from 'vitest';
import en from '../messages/en.json' with { type: 'json' };
import hi from '../messages/hi.json' with { type: 'json' };

function flatten(value: unknown, path = ''): Record<string, string> {
  if (typeof value === 'string') return { [path]: value };
  return Object.assign(
    {},
    ...Object.entries(value as object).map(([key, v]) => flatten(v, path ? `${path}.${key}` : key)),
  ) as Record<string, string>;
}
const placeholders = (text: string) => [...text.matchAll(/\{(\w+)/g)].map((m) => m[1]).filter((n) => n !== undefined);
const english = flatten(en);
const hindi = flatten(hi);

describe('translations', () => {
  it('have the same keys in both languages', () => {
    expect(Object.keys(hindi).sort()).toEqual(Object.keys(english).sort());
  });
  it('use the same placeholders', () => {
    for (const [key, text] of Object.entries(english)) {
      // Words inside a select branch also follow "{", so compare the names used as arguments.
      const names = (s: string) => new Set(placeholders(s).filter((n) => /^(id|email|name|date|number|prefix|count|file|create|update|error|skipped|actor|action|what)$/.test(n)));
      expect(names(hindi[key] ?? ''), key).toEqual(names(text));
    }
  });
  it('explain every error the API can return', () => {
    for (const code of ERROR_CODES) expect(english).toHaveProperty([`errors.${code}`]);
  });
});
