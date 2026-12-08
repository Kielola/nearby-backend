import { Inject, Injectable, Logger } from '@nestjs/common';
import * as admin from 'firebase-admin';
import { and, eq } from 'drizzle-orm';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DRIZZLE } from '../database/database.module';
import * as schema from '../database/all-schema';

export interface PushPayload {
  title: string;
  body: string;
  /** String values only — FCM data messages cannot carry numbers or objects. */
  data?: Record<string, string>;
}

/**
 * Web push, through Firebase Cloud Messaging.
 *
 * Rules this file follows, all of them learned the hard way:
 *
 *  - **Never throw.** A push is a courtesy on top of a notification that is
 *    already saved in Postgres. If FCM is misconfigured, rate-limited or simply
 *    unreachable, the comment that triggered it must still be saved and must
 *    still appear in the in-app list. Every path here swallows its own errors.
 *
 *  - **No credentials, no push.** `getFirebaseAuth` is what initialises the
 *    admin SDK; if the app has not been configured, this returns quietly rather
 *    than starting a crash loop on a free-tier host.
 *
 *  - **Dead tokens get deleted.** FCM tells us when a token is unregistered or
 *    malformed. Keeping it would mean every future send repeats the same
 *    failure for every notification, forever.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(@Inject(DRIZZLE) private readonly db: PostgresJsDatabase<typeof schema>) {}

  async sendToUser(userId: string, payload: PushPayload): Promise<number> {
    try {
      const tokens = await this.db
        .select({ token: schema.deviceTokens.token })
        .from(schema.deviceTokens)
        .where(eq(schema.deviceTokens.userId, userId));

      if (tokens.length === 0) return 0;
      if (!process.env.FIREBASE_PROJECT_ID || !process.env.FIREBASE_PRIVATE_KEY) return 0;

      const response = await admin.messaging().sendEachForMulticast({
        tokens: tokens.map((t) => t.token),
        notification: { title: payload.title, body: payload.body },
        data: payload.data,
      });

      // Clean up tokens FCM rejected as gone. A transient failure (quota,
      // unavailable) must not delete a token that is still valid.
      const dead: string[] = [];
      response.responses.forEach((r, i) => {
        const code = r.error?.code ?? '';
        if (
          code === 'messaging/registration-token-not-registered' ||
          code === 'messaging/invalid-registration-token' ||
          code === 'messaging/invalid-argument'
        ) {
          dead.push(tokens[i].token);
        }
      });

      for (const token of dead) {
        await this.db
          .delete(schema.deviceTokens)
          .where(eq(schema.deviceTokens.token, token))
          .catch(() => undefined);
      }

      return response.successCount;
    } catch (err) {
      this.logger.warn(
        `push skipped for ${userId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return 0;
    }
  }

  /** Registers or refreshes a device. Same token twice updates, never duplicates. */
  async registerToken(userId: string, token: string, platform: string) {
    await this.db
      .insert(schema.deviceTokens)
      .values({ userId, token, platform })
      .onConflictDoUpdate({
        target: schema.deviceTokens.token,
        set: { userId, platform, lastSeenAt: new Date() },
      });
    return { registered: true };
  }

  async removeToken(userId: string, token: string) {
    // Scoped to the caller. A token is unguessable, but a delete by token alone
    // would still let one account unregister another's device if it ever leaked.
    await this.db
      .delete(schema.deviceTokens)
      .where(and(eq(schema.deviceTokens.token, token), eq(schema.deviceTokens.userId, userId)));
    return { removed: true };
  }
}
