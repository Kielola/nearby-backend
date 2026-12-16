import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DRIZZLE } from './database/database.module';

// @Injectable() marks this class as something Nest's DI container is
// allowed to create and inject elsewhere. Without this decorator,
// Nest would refuse to wire it into AppController.
@Injectable()
export class AppService {
  constructor(@Inject(DRIZZLE) private readonly db: any) {}

  /**
   * Liveness only. Deliberately does NOT touch the database.
   *
   * This is what the host polls (Render's `healthCheckPath`). If it queried
   * Postgres, a database that is slow to wake — or asleep, which Aiven's free
   * plan does — would fail the platform's health check and the platform would
   * restart the service, which cannot possibly help and produces a restart loop.
   */
  getHealthStatus() {
    return {
      status: 'ok',
      service: 'nearby-backend',
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness: is the database actually reachable?
   *
   * Separate from `/health` on purpose. A free-tier database (Aiven free plan,
   * Neon's idle suspend) can be asleep while the API is perfectly healthy, and
   * conflating the two makes the platform restart a service that is fine.
   *
   * What it IS for: a free uptime pinger (cron-job.org, UptimeRobot) hitting
   * this endpoint every ten minutes keeps the database awake without keeping the
   * API in a restart loop. It is also the fastest way to answer "did the
   * connection string take?" after a migration — no client needed.
   */
  async getDatabaseStatus() {
    const started = Date.now();
    try {
      await this.db.execute(sql`select 1`);
      return {
        status: 'ok',
        database: 'reachable',
        latencyMs: Date.now() - started,
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      // Deliberately no stack trace and no connection string: this endpoint is
      // public, and a stack trace here would leak the database host and user.
      return {
        status: 'error',
        database: 'unreachable',
        reason: error instanceof Error ? error.message.split('\n')[0] : 'unknown',
        latencyMs: Date.now() - started,
        timestamp: new Date().toISOString(),
      };
    }
  }
}
