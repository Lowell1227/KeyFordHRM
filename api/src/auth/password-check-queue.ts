import { ServiceUnavailableException } from '@nestjs/common';

const busy = () => new ServiceUnavailableException('登录请求较多，请稍后重试');

export function requireLiveLogin(signal?: AbortSignal) {
  if (signal?.aborted) throw busy();
}

// Keep work cancellable until a native worker can run it. Never share a password check between logins.
export class PasswordCheckQueue {
  private active = 0;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly workers = 4, private readonly maxWaiting = 128) {}

  async run(check: () => Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
    requireLiveLogin(signal);
    if (this.active < this.workers) {
      this.active++;
    } else {
      if (this.waiting.size >= this.maxWaiting) throw busy();
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          if (this.waiting.delete(resume)) reject(busy());
        };
        const resume = () => {
          signal?.removeEventListener('abort', cancel);
          resolve();
        };
        this.waiting.add(resume);
        signal?.addEventListener('abort', cancel, { once: true });
      });
    }

    try {
      requireLiveLogin(signal);
      const verified = await check();
      requireLiveLogin(signal);
      return verified;
    } finally {
      // A running bcrypt call cannot be interrupted. Transfer its slot only after it settles.
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else {
        this.active--;
      }
    }
  }
}
