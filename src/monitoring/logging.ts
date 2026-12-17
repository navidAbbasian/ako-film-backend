import type { Params } from 'nestjs-pino';

/**
 * Structured JSON logs (pino): one line per HTTP request with a request id,
 * latency, status and the error message/stack when something failed.
 * Readable pretty output in development; JSON in production (for Loki).
 */
export function loggerParams(env: NodeJS.ProcessEnv = process.env): Params {
  const production = env.NODE_ENV === 'production';
  const ignored = /^\/(api\/)?(health|metrics|play\/stats)$/;
  return {
    pinoHttp: {
      level: env.LOG_LEVEL || 'info',
      // secrets never reach the logs
      redact: [
        'req.headers.authorization',
        'req.headers["x-auth-token"]',
        'req.headers.cookie',
        'res.headers["set-cookie"]',
      ],
      genReqId: (req, res) => {
        const fromClient = (
          req.headers['x-request-id'] as string | undefined
        )?.slice(0, 64);
        const id =
          fromClient || res.getHeader('x-request-id') || crypto.randomUUID();
        res.setHeader('x-request-id', id);
        return id;
      },
      serializers: {
        req(req: { method?: string; url?: string; remoteAddress?: string }) {
          return { method: req.method, url: req.url, ip: req.remoteAddress };
        },
        res(res: { statusCode?: number }) {
          return { status: res.statusCode };
        },
      },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500
          ? 'error'
          : res.statusCode >= 400
            ? 'warn'
            : 'info',
      autoLogging: {
        // static probes and every successful HLS segment request
        ignore: (req: { url?: string }) =>
          ignored.test(req.url ?? '') || (req.url ?? '').includes('/hls/'),
      },
      ...(production
        ? {}
        : {
            transport: {
              target: 'pino-pretty',
              options: {
                singleLine: true,
                translateTime: 'HH:MM:ss',
                messageFormat:
                  '{context}: {msg} ({req.method} {req.url} → {res.status}, {responseTime}ms)',
                ignore:
                  'pid,hostname,context,req,res,responseTime,reqId,level,time,msg',
              },
            },
          }),
    },
  };
}
