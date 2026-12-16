import { Controller, Get, Res } from '@nestjs/common';
import type { Response } from 'express';
import { AppService } from './app.service';

// @Controller('') means every route in this class is prefixed with
// nothing — so @Get('health') below becomes GET /health
@Controller()
export class AppController {
  // Nest sees AppService in the constructor and automatically creates
  // (or reuses) an instance and hands it to us. This is "dependency
  // injection" — you never write `new AppService()` yourself.
  constructor(private readonly appService: AppService) {}

  @Get('health')
  getHealth() {
    return this.appService.getHealthStatus();
  }

  /**
   * GET /health/db — liveness of the API *and* the database.
   *
   * Returns 200 with `status: "ok"` only when a real query succeeds. Two uses:
   *
   *   1. After pointing DATABASE_URL at a new server (Neon → Aiven), this is
   *      the one-line answer to "did it take?", from any browser or curl.
   *   2. A free uptime pinger on this URL keeps a free-tier database from
   *      suspending. Point the pinger HERE, not at /health — that one never
   *      touches Postgres, so it would not keep it awake.
   *
   * 503 rather than 200-with-an-error-body: a monitoring service has to be able
   * to tell "up" from "up but useless" without parsing JSON.
   */
  @Get('health/db')
  async getDatabaseHealth(@Res({ passthrough: true }) res: Response) {
    const status = await this.appService.getDatabaseStatus();
    if (status.status !== 'ok') res.status(503);
    return status;
  }
}
