/** drizzle wraps the driver error, so the SQLSTATE lives on `err.cause` (or on `err` itself for raw pg errors). */
export function isUniqueViolation(e: unknown): boolean {
  const code = (x: unknown) => (x as { code?: string } | null)?.code;
  return code(e) === '23505' || code((e as { cause?: unknown } | null)?.cause) === '23505';
}
