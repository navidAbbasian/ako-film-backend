import { Injectable } from '@nestjs/common';

@Injectable()
export class AppService {
  health() {
    return {
      status: 'ok',
      service: 'ako-film-api',
      ts: new Date().toISOString(),
    };
  }
}
