import { ServiceUnavailableException } from '@nestjs/common';
import { PasswordCheckQueue } from './password-check-queue';

describe('work waiting for a password check', () => {
  it('removes disconnected requests immediately and preserves FIFO for live requests', async () => {
    const queue = new PasswordCheckQueue(1, 2);
    const work = jest.fn(async (_n: number) => true);
    let finish!: (ok: boolean) => void;
    const first = queue.run(() => new Promise<boolean>(done => { finish = done; }));
    const abandoned = new AbortController();
    const second = queue.run(() => work(2), abandoned.signal);
    const third = queue.run(() => work(3));
    await expect(queue.run(() => work(4))).rejects.toThrow(ServiceUnavailableException);
    abandoned.abort();
    const last = queue.run(() => work(5));
    await expect(second).rejects.toThrow(ServiceUnavailableException);
    expect(work).not.toHaveBeenCalled();
    finish(true);
    await expect(Promise.all([first, third, last])).resolves.toEqual([true, true, true]);
    expect(work.mock.calls).toEqual([[3], [5]]);
  });

  it('keeps an in-flight slot until the worker returns and releases it on errors', async () => {
    const queue = new PasswordCheckQueue(1, 1);
    const abort = new AbortController();
    let finish!: (ok: boolean) => void;
    const active = queue.run(() => new Promise<boolean>(done => { finish = done; }), abort.signal);
    abort.abort();
    const failed = jest.fn(async () => { throw new Error('worker failed'); });
    const other = queue.run(failed);
    await expect(queue.run(failed, abort.signal)).rejects.toThrow(ServiceUnavailableException);
    expect(failed).not.toHaveBeenCalled();
    finish(true);
    await expect(active).rejects.toThrow(ServiceUnavailableException);
    await expect(other).rejects.toThrow('worker failed');
    await expect(queue.run(async () => false)).resolves.toBe(false);
    expect(failed).toHaveBeenCalledTimes(1);
  });
});
