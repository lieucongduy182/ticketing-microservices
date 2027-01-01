// Only same-origin paths may be a post-login target; `//host` and `/\host` are read by browsers as other origins.
export const safeNext = (raw: string | null): string =>
  raw !== null && raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') ? raw : '/';
