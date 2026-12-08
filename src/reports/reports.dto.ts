import { z } from 'zod';

/**
 * A report can point at a person or at one of their things.
 *
 * `targetType` defaults to 'user' so an older client that only knows
 * `reportedUserId` still works. New clients send both: the type is what the
 * moderation queue needs, and the resolved owner is what the auto-ban
 * threshold counts.
 */
export const createReportSchema = z
  .object({
    targetType: z.enum(['user', 'listing', 'post', 'group_message']).default('user'),
    targetId: z.string().uuid().optional(),
    /** Legacy field. Treated as targetId when targetType is 'user'. */
    reportedUserId: z.string().uuid().optional(),
    reason: z.string().trim().min(3).max(1000),
  })
  .refine((d) => Boolean(d.targetId ?? d.reportedUserId), {
    message: 'A report needs something to point at',
  })
  .transform((d) => ({
    ...d,
    targetId: d.targetId ?? d.reportedUserId!,
  }));

export type CreateReportDto = z.infer<typeof createReportSchema>;

export const listReportsSchema = z.object({
  status: z.enum(['open', 'actioned', 'dismissed', 'all']).default('open'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type ListReportsDto = z.infer<typeof listReportsSchema>;

export const resolveReportSchema = z.object({
  action: z.enum(['actioned', 'dismissed']),
  note: z.string().trim().max(500).optional(),
  /** Ban the account the report is against, in the same step. */
  banTarget: z.boolean().default(false),
});
export type ResolveReportDto = z.infer<typeof resolveReportSchema>;
