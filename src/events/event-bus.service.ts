import { Injectable } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ReviewEventName, ReviewEventPayload } from './types';

@Injectable()
export class EventBus {
  constructor(private readonly emitter: EventEmitter2) {}

  emit<N extends ReviewEventName>(name: N, payload: ReviewEventPayload<N>): boolean {
    return this.emitter.emit(name, payload);
  }
}
