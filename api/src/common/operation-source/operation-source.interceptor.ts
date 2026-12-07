import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable } from 'rxjs';
import { OperationSourceContextService } from './operation-source-context.service';

@Injectable()
export class OperationSourceInterceptor implements NestInterceptor {
  constructor(private readonly context: OperationSourceContextService) {}

  intercept(execution: ExecutionContext, next: CallHandler): Observable<unknown> {
    const source = this.context.fromUser(execution.switchToHttp().getRequest().user);
    return new Observable(observer => {
      const scope = this.context.open(source);
      try {
        const subscription = scope.run(() => next.handle().subscribe(observer));
        return () => { scope.close(); subscription.unsubscribe(); };
      } catch (error) { scope.close(); throw error; }
    });
  }
}
