import argon2 from 'argon2';
import type { PasswordHasher } from '../application/ports.js';

export class Argon2PasswordHasher implements PasswordHasher {
  hash(pw: string): Promise<string> {
    return argon2.hash(pw, { type: argon2.argon2id });
  }

  verify(hash: string, pw: string): Promise<boolean> {
    return argon2.verify(hash, pw);
  }
}
