const BASE = 'http://internal.invalid';

// URL parsing drops tab/CR/LF and treats `\` as `/`, so `/\t/host` or `/\host` would be read as `//host`
// (another origin). Reject those characters outright, then confirm the result still resolves on our own origin.
export const safeNext = (raw: string | null): string => {
  if (raw === null || !raw.startsWith('/') || /[\u0000-\u001f\\]/.test(raw)) return '/';
  try {
    return new URL(raw, BASE).origin === BASE ? raw : '/';
  } catch {
    return '/';
  }
};
