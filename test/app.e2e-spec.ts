/* eslint-disable @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-assignment -- supertest bodies are untyped */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { Test } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { TorrentService } from './../src/torrent/torrent.service';

// Requires Postgres + Redis (docker compose up -d). The real torrent engine is
// stubbed: WebTorrent v3 is ESM-only, which jest's CJS runtime can't import.
// Torrent playback is covered by test/smoke-torrent.mjs against a live server.
describe('API (e2e)', () => {
  let app: INestApplication<App>;
  const unique = Date.now();
  const email = `e2e-${unique}@example.com`;
  const password = 'secret123';

  beforeAll(async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(TorrentService)
      .useValue({})
      .compile();
    app = mod.createNestApplication();
    app.setGlobalPrefix('api');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, transform: true }),
    );
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/health')
      .expect(200);
    expect(res.body.status).toBe('ok');
  });

  describe('auth', () => {
    let token: string;

    it('registers and never leaks the password hash', async () => {
      const res = await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({ email, displayName: 'E2E User', password })
        .expect(201);
      expect(res.body.accessToken).toEqual(expect.any(String));
      expect(res.body.user.email).toBe(email);
      expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|\$2[aby]\$/);
    });

    it('rejects a duplicate email, including different casing/whitespace', async () => {
      for (const e of [email, email.toUpperCase(), ` ${email} `]) {
        await request(app.getHttpServer())
          .post('/api/auth/register')
          .send({ email: e, displayName: 'E2E User', password })
          .expect(409);
      }
    });

    it('validates input', async () => {
      await request(app.getHttpServer())
        .post('/api/auth/register')
        .send({ email: 'nope', displayName: 'x', password: '1' })
        .expect(400);
    });

    it('logs in (case-insensitive email) and rejects bad credentials', async () => {
      const ok = await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: email.toUpperCase(), password })
        .expect(201);
      token = ok.body.accessToken;
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email, password: 'wrong-password' })
        .expect(401);
      await request(app.getHttpServer())
        .post('/api/auth/login')
        .send({ email: `nobody-${unique}@example.com`, password })
        .expect(401);
    });

    it('GET /me requires a valid token', async () => {
      await request(app.getHttpServer()).get('/api/auth/me').expect(401);
      await request(app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}x`)
        .expect(401);
      const me = await request(app.getHttpServer())
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      expect(me.body.email).toBe(email);
    });
  });
});
