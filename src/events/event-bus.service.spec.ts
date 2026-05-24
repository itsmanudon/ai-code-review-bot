import { Test } from '@nestjs/testing';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { EventBus } from './event-bus.service';
import { REVIEW_EVENTS, PrReviewRequestedPayload } from './types';

describe('EventBus', () => {
  let bus: EventBus;
  let emitter: EventEmitter2;

  beforeEach(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot({ wildcard: true, delimiter: '.' })],
      providers: [EventBus],
    }).compile();
    bus = moduleRef.get(EventBus);
    emitter = moduleRef.get(EventEmitter2);
  });

  it('forwards typed payload to the underlying emitter', () => {
    const handler = jest.fn();
    emitter.on(REVIEW_EVENTS.Requested, handler);

    const payload: PrReviewRequestedPayload = {
      deliveryId: 'd1',
      installationId: 1,
      owner: 'acme',
      repo: 'app',
      prNumber: 42,
      headSha: 'abc',
      baseSha: 'def',
      action: 'opened',
      enqueuedAt: new Date().toISOString(),
    };

    bus.emit(REVIEW_EVENTS.Requested, payload);

    expect(handler).toHaveBeenCalledTimes(1);
    expect(handler).toHaveBeenCalledWith(payload);
  });
});
