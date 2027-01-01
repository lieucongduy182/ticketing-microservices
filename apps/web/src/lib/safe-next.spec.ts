import { describe, expect, it } from 'vitest';
import { safeNext } from './safe-next';

describe('safeNext', () => {
  it('keeps a same-origin path', () => {
    expect(safeNext('/events/x')).toBe('/events/x');
  });

  it.each(['//evil.com', '/\\evil.com', 'https://evil.com', null])('rejects %s', (raw) => {
    expect(safeNext(raw)).toBe('/');
  });
});
