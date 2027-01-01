import {
  AggregateRoot,
  DomainError,
  Entity,
  conflict,
  forbidden,
  notFound,
  unauthorized,
  validation,
  type DomainEvent,
} from './index.js';

class Thing extends Entity {
  constructor(id: string) {
    super(id);
  }
}
class Other extends Entity {
  constructor(id: string) {
    super(id);
  }
}
class Order extends AggregateRoot {
  constructor(id: string) {
    super(id);
  }
  place(): void {
    this.record({ type: 'OrderPlaced', occurredAt: new Date() });
  }
}

describe('Entity.equals', () => {
  it('is true for same class and id', () => {
    expect(new Thing('1').equals(new Thing('1'))).toBe(true);
  });
  it('is false for different id, different class, or undefined', () => {
    expect(new Thing('1').equals(new Thing('2'))).toBe(false);
    expect(new Thing('1').equals(new Other('1'))).toBe(false);
    expect(new Thing('1').equals(undefined)).toBe(false);
  });
});

describe('AggregateRoot', () => {
  it('returns recorded events once, then nothing', () => {
    const o = new Order('1');
    o.place();
    const events: DomainEvent[] = o.pullEvents();
    expect(events.map((e) => e.type)).toEqual(['OrderPlaced']);
    expect(o.pullEvents()).toEqual([]);
  });
});

describe('DomainError', () => {
  it('validation carries code and details', () => {
    const e = validation('x', { a: 1 });
    expect(e).toBeInstanceOf(DomainError);
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('VALIDATION');
    expect(e.details?.a).toBe(1);
    expect(e.message).toBe('x');
  });
  it.each([
    [notFound, 'NOT_FOUND'],
    [conflict, 'CONFLICT'],
    [unauthorized, 'UNAUTHORIZED'],
    [forbidden, 'FORBIDDEN'],
  ] as const)('factory maps to %s', (factory, code) => {
    expect(factory('m').code).toBe(code);
  });
});
