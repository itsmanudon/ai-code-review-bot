export const REVIEW_EVENTS = {
  Requested: 'pr.review.requested',
  Started: 'pr.review.started',
  ChunkCompleted: 'pr.review.chunk.completed',
  Completed: 'pr.review.completed',
  Failed: 'pr.review.failed',
} as const;

export type ReviewEventName = (typeof REVIEW_EVENTS)[keyof typeof REVIEW_EVENTS];

export type PrAction = 'opened' | 'synchronize' | 'reopened' | 'ready_for_review';

export interface PrCoordinates {
  installationId: number;
  owner: string;
  repo: string;
  prNumber: number;
  headSha: string;
  baseSha: string;
}

export interface PrReviewRequestedPayload extends PrCoordinates {
  deliveryId: string;
  action: PrAction;
  enqueuedAt: string;
  /**
   * Optional suffix appended to the BullMQ jobId. Lets command-triggered
   * reviews (`/review`) bypass the same-head-SHA dedupe that's intentional
   * for webhook-triggered ones.
   */
  jobIdSuffix?: string;
}

export interface PrReviewStartedPayload extends PrCoordinates {
  deliveryId: string;
  jobId: string;
  startedAt: string;
}

export interface PrReviewChunkCompletedPayload extends PrCoordinates {
  deliveryId: string;
  jobId: string;
  chunkIndex: number;
  totalChunks: number;
}

export interface PrReviewCompletedPayload extends PrCoordinates {
  deliveryId: string;
  jobId: string;
  finishedAt: string;
  costUsd: number;
  findingsCount: number;
  recommendation: 'approve' | 'comment' | 'request_changes';
}

export interface PrReviewFailedPayload extends PrCoordinates {
  deliveryId: string;
  jobId: string;
  failedAt: string;
  reason: string;
  attempts: number;
}

export type ReviewEvent =
  | { name: typeof REVIEW_EVENTS.Requested; payload: PrReviewRequestedPayload }
  | { name: typeof REVIEW_EVENTS.Started; payload: PrReviewStartedPayload }
  | { name: typeof REVIEW_EVENTS.ChunkCompleted; payload: PrReviewChunkCompletedPayload }
  | { name: typeof REVIEW_EVENTS.Completed; payload: PrReviewCompletedPayload }
  | { name: typeof REVIEW_EVENTS.Failed; payload: PrReviewFailedPayload };

export type ReviewEventPayload<N extends ReviewEventName> = Extract<
  ReviewEvent,
  { name: N }
>['payload'];
