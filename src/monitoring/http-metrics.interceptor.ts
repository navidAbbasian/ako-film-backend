import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { Request, Response } from 'express';
import { MetricsService } from './metrics.service';

/** Records count + duration for every HTTP request (by route pattern). */
@Injectable()
export class HttpMetricsInterceptor implements NestInterceptor {
  constructor(private readonly metrics: MetricsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest<Request>();
    const res = context.switchToHttp().getResponse<Response>();
    // Express sets req.route once a route matched (e.g. "/api/play/:infoHash/:fileIdx/raw")
    const matched: unknown = (req as unknown as { route?: unknown }).route;
    const matchedPath =
      matched && typeof matched === 'object' && 'path' in matched
        ? (matched as { path?: unknown }).path
        : undefined;
    const route: string =
      typeof matchedPath === 'string' ? matchedPath : String(req.path);
    if (route === '/api/metrics' || route.endsWith('/health')) {
      return next.handle();
    }
    const started = process.hrtime.bigint();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      const seconds = Number(process.hrtime.bigint() - started) / 1e9;
      this.metrics.observeHttp(req.method, route, res.statusCode, seconds);
    };
    res.on('finish', finish);
    res.on('close', finish); // client went away before the end (seeks, closed player…)
    return next.handle();
  }
}
