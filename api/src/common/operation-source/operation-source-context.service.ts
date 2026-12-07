import { Injectable } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

export type OperationLoginMode = 'test' | 'formal' | 'unknown';
export type OperationAuthMethod = 'test_password' | 'password' | 'dingtalk' | 'service' | 'preview';
export interface OperationSourceContext {
  loginMode: OperationLoginMode;
  authMethod: OperationAuthMethod | null;
  actorUserId: string | null;
  requestId: string;
}
interface SourceScope { source: Readonly<OperationSourceContext>; closed: boolean }
const storage = new AsyncLocalStorage<SourceScope>();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const methods = new Set<OperationAuthMethod>(['test_password', 'password', 'dingtalk', 'service', 'preview']);

@Injectable()
export class OperationSourceContextService {
  unknown(): OperationSourceContext {
    return { loginMode: 'unknown', authMethod: null, actorUserId: null, requestId: randomUUID() };
  }

  /** Only the authenticated server user is accepted, never request headers or a body. */
  fromUser(user?: { id?: string; loginMode?: string; authMethod?: string } | null): OperationSourceContext {
    const authMethod = methods.has(user?.authMethod as OperationAuthMethod) ? user!.authMethod as OperationAuthMethod : null;
    const trustedPair = user?.loginMode === 'test' && (authMethod === 'test_password' || authMethod === 'preview')
      || user?.loginMode === 'formal' && (authMethod === 'password' || authMethod === 'dingtalk' || authMethod === 'service');
    return { loginMode: trustedPair ? user!.loginMode as OperationLoginMode : 'unknown', authMethod,
      actorUserId: user?.id && uuid.test(user.id) ? user.id : null, requestId: randomUUID() };
  }

  get(): Readonly<OperationSourceContext> {
    const scope = storage.getStore();
    return scope && !scope.closed ? scope.source : this.unknown();
  }

  open(source: OperationSourceContext) {
    const scope: SourceScope = { source: Object.freeze({ ...source }), closed: false };
    return { run: <T>(work: () => T): T => storage.run(scope, work), close: () => { scope.closed = true; } };
  }

  run<T>(source: OperationSourceContext, work: () => T): T {
    const scope = this.open(source);
    try {
      const result = scope.run(work);
      if (result && typeof (result as any).then === 'function') {
        return scope.run(() => Promise.resolve(result)).finally(scope.close) as T;
      }
      scope.close();
      return result;
    } catch (error) { scope.close(); throw error; }
  }

  runUnknown<T>(work: () => T): T { return this.run(this.unknown(), work); }
}
