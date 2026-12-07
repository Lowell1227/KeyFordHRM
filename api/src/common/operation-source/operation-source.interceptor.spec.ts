import { lastValueFrom, Observable, of } from 'rxjs';
import { OperationSourceContextService } from './operation-source-context.service';
import { OperationSourceInterceptor } from './operation-source.interceptor';
import { randomUUID } from 'node:crypto';

describe('authenticated operation source interceptor', () => {
  it('uses server auth and closes delayed callbacks after observable completion', async () => {
    const context = new OperationSourceContextService(), interceptor = new OperationSourceInterceptor(context);
    let delayed: Promise<string>;
    const execution = { switchToHttp: () => ({ getRequest: () => ({
      user: { id: randomUUID(), loginMode: 'test', authMethod: 'test_password' },
      body: { loginMode: 'formal' }, headers: { 'x-login-mode': 'formal' },
    }) }) } as any;
    const result = await lastValueFrom(interceptor.intercept(execution, { handle: () => new Observable(observer => {
      expect(context.get().loginMode).toBe('test');
      delayed = new Promise(resolve => setImmediate(() => resolve(context.get().loginMode)));
      observer.next('saved'); observer.complete();
    }) }));
    expect(result).toBe('saved');
    expect(await delayed!).toBe('unknown');
  });

  it('leaves anonymous operations unknown even if a body forges a source', async () => {
    const context = new OperationSourceContextService(), interceptor = new OperationSourceInterceptor(context);
    const execution = { switchToHttp: () => ({ getRequest: () => ({ body: { loginMode: 'formal' } }) }) } as any;
    const result = await lastValueFrom(interceptor.intercept(execution, { handle: () => of(context.get()) }));
    expect((result as any).loginMode).toBe('unknown');
  });
});
