import { describe, expect, it } from 'vitest';
import {
  CircuitBreaker,
  CircuitState,
  RequestDeadline,
  computeRetryBackoffMs,
  isRetryEligible,
} from '../src/index.js';

describe('@gateforge/resilience — circuit breaker', () => {
  it('transitions CLOSED -> OPEN -> HALF_OPEN -> CLOSED with strict probe cap', () => {
    let now = 1000;
    /** @type {string[]} */
    const transitions = [];
    const breaker = new CircuitBreaker({
      instanceId: 'order-1',
      failureThreshold: 2,
      observationWindowMs: 10_000,
      openDurationMs: 5000,
      halfOpenMaxProbes: 1,
      recoverySuccessThreshold: 2,
      nowMs: () => now,
      onTransition: (evt) => transitions.push(`${evt.from}->${evt.to}`),
    });

    const p1 = breaker.acquire();
    const p2 = breaker.acquire();
    expect(p1).not.toBeNull();
    expect(p2).not.toBeNull();

    breaker.recordFailure(/** @type {{ isHalfOpen: boolean }} */ (p1));
    expect(breaker.state).toBe(CircuitState.CLOSED);
    breaker.recordFailure(/** @type {{ isHalfOpen: boolean }} */ (p2));
    expect(breaker.state).toBe(CircuitState.OPEN);
    expect(breaker.acquire()).toBeNull();

    // Advance past open duration -> HALF_OPEN, only 1 concurrent probe allowed
    now += 6000;
    const probe1 = breaker.acquire();
    expect(probe1?.isHalfOpen).toBe(true);
    expect(breaker.state).toBe(CircuitState.HALF_OPEN);
    expect(breaker.acquire()).toBeNull();

    // Fail probe -> immediately reopen
    breaker.recordFailure(/** @type {{ isHalfOpen: boolean }} */ (probe1));
    expect(breaker.state).toBe(CircuitState.OPEN);

    // Recover after 2 successful probes
    now += 6000;
    const rec1 = breaker.acquire();
    breaker.recordSuccess(/** @type {{ isHalfOpen: boolean }} */ (rec1));
    expect(breaker.state).toBe(CircuitState.HALF_OPEN);
    const rec2 = breaker.acquire();
    breaker.recordSuccess(/** @type {{ isHalfOpen: boolean }} */ (rec2));
    expect(breaker.state).toBe(CircuitState.CLOSED);
    expect(transitions).toEqual([
      'CLOSED->OPEN',
      'OPEN->HALF_OPEN',
      'HALF_OPEN->OPEN',
      'OPEN->HALF_OPEN',
      'HALF_OPEN->CLOSED',
    ]);
  });
});

describe('@gateforge/resilience — deadlines & retries', () => {
  it('tracks single remaining deadline and caps exponential backoff', () => {
    let now = 1000;
    const deadline = new RequestDeadline(500, () => now);
    expect(deadline.remainingMs()).toBe(500);
    now += 350;
    expect(deadline.remainingMs()).toBe(150);
    expect(deadline.isExpired()).toBe(false);

    const backoff = computeRetryBackoffMs({
      attempt: 3,
      initialBackoffMs: 100,
      maxBackoffMs: 1000,
      remainingDeadlineMs: 150,
      random: () => 1,
    });
    expect(backoff).toBe(150);

    now += 200;
    expect(deadline.isExpired()).toBe(true);
  });

  it('protects non-idempotent POST, non-replayable streams, started responses, and exhausted deadlines', () => {
    const base = {
      enabled: true,
      attempt: 1,
      maxAttempts: 3,
      method: 'GET',
      allowNonIdempotent: false,
      bodyReplayable: true,
      responseStarted: false,
      clientAborted: false,
      remainingDeadlineMs: 1000,
      errorCode: 'ECONNREFUSED',
    };

    expect(isRetryEligible(base).eligible).toBe(true);
    expect(isRetryEligible({ ...base, method: 'POST' }).reason).toBe('METHOD_NOT_SAFE');
    expect(isRetryEligible({ ...base, bodyReplayable: false }).reason).toBe('BODY_NOT_REPLAYABLE');
    expect(isRetryEligible({ ...base, responseStarted: true }).reason).toBe(
      'RESPONSE_ALREADY_STARTED',
    );
    expect(isRetryEligible({ ...base, clientAborted: true }).reason).toBe('CLIENT_ABORTED');
    expect(isRetryEligible({ ...base, remainingDeadlineMs: 0 }).reason).toBe('DEADLINE_EXHAUSTED');
    expect(isRetryEligible({ ...base, attempt: 3 }).reason).toBe('MAX_ATTEMPTS_REACHED');
    expect(isRetryEligible({ ...base, errorCode: undefined, statusCode: 400 }).reason).toBe(
      'NON_RETRYABLE_OUTCOME',
    );
  });
});
