import { validation } from '@ticketing/ddd';

export function assertPasswordPolicy(pw: string): void {
  if (pw.length < 8 || pw.length > 128) throw validation('Password must be 8-128 characters');
}
