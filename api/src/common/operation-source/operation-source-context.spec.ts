import { randomUUID } from 'node:crypto';

describe('operation source request scope', () => {
  function service() {
    const { OperationSourceContextService } = require('./operation-source-context.service');
    return new OperationSourceContextService();
  }
  const source = () => ({ loginMode: 'test', authMethod: 'test_password', actorUserId: randomUUID(), requestId: randomUUID() });

  it('keeps simultaneous actors apart and restores the outer source', async () => {
    const context = service(), first = source(), second = source();
    const seen = await Promise.all([first, second].map(item => context.run(item, async () => {
      await new Promise(resolve => setImmediate(resolve));
      expect(context.get()).toEqual(item);
      return context.get().requestId;
    })));
    expect(seen).toEqual([first.requestId, second.requestId]);
    expect(context.get().loginMode).toBe('unknown');
  });

  it('closes inherited asynchronous work when its request scope finishes', async () => {
    const context = service(), item = source();
    let later: Promise<any>;
    context.run(item, () => {
      later = new Promise(resolve => setImmediate(() => resolve(context.get())));
      expect(context.get().loginMode).toBe('test');
    });
    expect((await later!).loginMode).toBe('unknown');
  });

  it('ignores client request identifiers and invalid auth combinations', () => {
    const context = service(), id = randomUUID();
    const first = context.fromUser({ id, loginMode: 'test', authMethod: 'test_password' });
    const second = context.fromUser({ id, loginMode: 'test', authMethod: 'test_password' });
    expect(first.actorUserId).toBe(id);
    expect(first.requestId).not.toBe(second.requestId);
    expect(context.fromUser({ id, loginMode: 'formal', authMethod: 'test_password' }).loginMode).toBe('unknown');
    expect(context.fromUser({ id, loginMode: 'test', authMethod: 'secret-token-value' }).authMethod).toBeNull();
  });

  it('does not let a nested unknown scope erase its parent', async () => {
    const context = service(), item = source();
    await context.run(item, async () => {
      await context.runUnknown(async () => expect(context.get().loginMode).toBe('unknown'));
      expect(context.get()).toEqual(item);
    });
  });

  it('starts lazy thenables inside the source scope', async () => {
    const context = service(), item = source();
    const seen = await context.run(item, () => ({ then: (resolve: (value: unknown) => void) => resolve(context.get()) }));
    expect(seen).toEqual(item);
  });
});
