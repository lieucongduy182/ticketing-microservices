import { validation } from '@ticketing/ddd';

const FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class Email {
  private constructor(readonly value: string) {}

  static parse(raw: string): Email {
    const value = raw.trim().toLowerCase();
    if (!FORMAT.test(value)) throw validation('Invalid email');
    return new Email(value);
  }
}
