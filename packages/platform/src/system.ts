import { v7 } from 'uuid';

/** Production `Clock` and `IdGenerator` adapters (UUIDv7); each service declares the ports structurally. */
export class SystemClock {
  now(): Date {
    return new Date();
  }
}

export class UuidV7Generator {
  next(): string {
    return v7();
  }
}
