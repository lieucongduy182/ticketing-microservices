import { Entity } from './entity.js';

export interface DomainEvent {
  readonly type: string;
  readonly occurredAt: Date;
}

export abstract class AggregateRoot<TId extends string = string> extends Entity<TId> {
  private events: DomainEvent[] = [];

  protected record(e: DomainEvent): void {
    this.events.push(e);
  }

  pullEvents(): DomainEvent[] {
    const pulled = this.events;
    this.events = [];
    return pulled;
  }
}
