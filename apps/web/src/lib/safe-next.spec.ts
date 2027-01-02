import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

describe('safeNext', () => {
  it('keeps a same-origin path', () => {
    expect(safeNext('/events/x')).toBe('/events/x');
  });

  it('keeps query and fragment', () => {
    expect(safeNext('/events/x?y=1#z')).toBe('/events/x?y=1#z');
  });

  it.each([
    '//evil.com',
    '/\\evil.com',
    'https://evil.com',
    null,
    '/\t/evil.com',
    '/\n/evil.com',
    '/\r/evil.com',
    '/\t\\evil.com',
  ])('rejects %s', (raw) => {
    expect(safeNext(raw)).toBe('/');
  });
});
