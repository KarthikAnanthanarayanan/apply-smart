// Who a request is for. key: the user (one request of theirs is sent at a time); again: a retry or a second read of a
// resume, which waits behind every first try.
export interface Requester {
  key: string;
  again?: boolean;
}

export interface LineLimits {
  maxInFlight: number; // requests sent at once
  perWindow: number; // requests sent in any one window (a minute)
}

interface Waiter {
  key: string;
  start: () => void;
}

// One line for every request of a kind in this process. A request starts once fewer than maxInFlight are in flight,
// fewer than perWindow were sent in the last window, and none of its user's is in flight. Waiting first tries go
// before waiting retries; within each, users take turns (round robin), so one user's many requests can't hold back
// another's one.
export class FairLine {
  // Users with a request waiting, in turn order, each with theirs oldest first: [first tries, retries].
  private readonly waiting = [new Map<string, Waiter[]>(), new Map<string, Waiter[]>()] as const;
  private readonly busyKeys = new Set<string>();
  private readonly sent: number[] = []; // when each request in the last window started, oldest first
  private inFlight = 0;
  private timer: NodeJS.Timeout | undefined;

  constructor(
    private readonly limits: () => LineLimits,
    private readonly windowMs = 60_000,
    private readonly now: () => number = Date.now,
  ) {}

  async run<T>(requester: Requester, request: () => Promise<T>): Promise<T> {
    await new Promise<void>((start) => {
      const queues = this.waiting[requester.again ? 1 : 0];
      const queue = queues.get(requester.key) ?? [];
      queue.push({ key: requester.key, start });
      queues.set(requester.key, queue);
      this.pump();
    });
    try {
      return await request();
    } finally {
      this.inFlight--;
      this.busyKeys.delete(requester.key);
      this.pump();
    }
  }

  // Requests in flight and sent in the current window, for tests and logs.
  stats(): { inFlight: number; sentInWindow: number; waiting: number } {
    this.forgetOld();
    const waiting = this.waiting.reduce((sum, queues) => sum + [...queues.values()].reduce((n, q) => n + q.length, 0), 0);
    return { inFlight: this.inFlight, sentInWindow: this.sent.length, waiting };
  }

  // Starts every waiting request that may start now; when the window is what holds them, looks again once it moves.
  private pump(): void {
    const { maxInFlight, perWindow } = this.limits();
    for (;;) {
      if (this.inFlight >= maxInFlight) return;
      this.forgetOld();
      const next = this.nextWaiter();
      if (!next) return;
      if (this.sent.length >= perWindow) {
        this.wakeWhenWindowMoves();
        return;
      }
      const waiter = this.take(next);
      this.inFlight++;
      this.busyKeys.add(waiter.key);
      this.sent.push(this.now());
      waiter.start();
    }
  }

  // The first waiting request whose user has none in flight: first tries before retries, users in turn.
  private nextWaiter(): { key: string; queues: Map<string, Waiter[]> } | null {
    for (const queues of this.waiting) {
      for (const key of queues.keys()) {
        if (!this.busyKeys.has(key)) return { key, queues };
      }
    }
    return null;
  }

  private take({ key, queues }: { key: string; queues: Map<string, Waiter[]> }): Waiter {
    const queue = queues.get(key)!;
    const waiter = queue.shift()!;
    // To the back of the turn order with whatever else they have waiting.
    queues.delete(key);
    if (queue.length > 0) queues.set(key, queue);
    return waiter;
  }

  private forgetOld(): void {
    const cutoff = this.now() - this.windowMs;
    while (this.sent.length > 0 && this.sent[0]! <= cutoff) this.sent.shift();
  }

  private wakeWhenWindowMoves(): void {
    if (this.timer) return;
    const wait = Math.max(0, this.sent[0]! + this.windowMs - this.now() + 1);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.pump();
    }, wait);
  }
}
