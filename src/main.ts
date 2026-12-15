import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AppModule } from './app.module';
import type { NestExpressApplication } from '@nestjs/platform-express';

// The BitTorrent wire/DHT layer occasionally throws on malformed peer data
// (e.g. "not a number" from bencode). These are non-fatal per-peer faults —
// log and keep the engine alive instead of letting them crash the process.
const NON_FATAL =
  /(not a number|bencode|bittorrent|webtorrent|utp|ut_metadata)/i;
process.on('uncaughtException', (err) => {
  if (NON_FATAL.test(err.message) || NON_FATAL.test(err.stack ?? '')) {
    Logger.warn(`Ignored non-fatal torrent error: ${err.message}`, 'Torrent');
    return;
  }
  Logger.error(`Uncaught exception: ${err.message}`, err.stack, 'Process');
  process.exit(1);
});

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Uploaded subtitle files arrive base64-encoded in JSON.
  app.useBodyParser('json', { limit: '12mb' });
  // Behind our reverse proxy (Next / nginx): trust X-Forwarded-For.
  app.set('trust proxy', 'loopback');
  const config = app.get(ConfigService);

  // All routes live under /api
  app.setGlobalPrefix('api');

  // Validate & strip incoming DTOs automatically
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));

  // Allow the web app to call us
  const origins = (config.get<string>('CORS_ORIGIN') ?? 'http://localhost:3000')
    .split(',')
    .map((o) => o.trim());
  app.enableCors({ origin: origins, credentials: true });

  const port = config.get<number>('PORT') ?? 4000;
  await app.listen(port);
  Logger.log(
    `🎬 Ako Film API running on http://localhost:${port}/api`,
    'Bootstrap',
  );
}
void bootstrap();
