import { z } from 'zod';

/** Group creation. Town/interest are optional so a free-form group works. */
export const createGroupSchema = z.object({
  name: z.string().trim().min(3).max(60),
  description: z.string().trim().max(280).optional(),
  kind: z.enum(['town', 'interest', 'custom']).default('custom'),
  town: z.string().trim().max(60).optional(),
  interest: z.string().trim().max(60).optional(),
  coverUrl: z.string().url().max(500).optional(),
});
export type CreateGroupDto = z.infer<typeof createGroupSchema>;

/** A page of messages: newest first, `before` is the cursor. */
export const listGroupMessagesSchema = z.object({
  before: z.string().datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type ListGroupMessagesDto = z.infer<typeof listGroupMessagesSchema>;

export const postGroupMessageSchema = z
  .object({
    body: z.string().trim().max(4000).optional(),
    mediaUrl: z.string().url().max(500).optional(),
    mediaType: z.enum(['image', 'video', 'voice', 'document']).optional(),
    replyToMessageId: z.string().uuid().optional(),
  })
  // A message with no text and no media is a no-op, not an empty bubble.
  .refine((v) => Boolean(v.body?.length) || Boolean(v.mediaUrl), {
    message: 'A message needs text or media',
  });
export type PostGroupMessageDto = z.infer<typeof postGroupMessageSchema>;

export const reportGroupContentSchema = z
  .object({
    reason: z.enum([
      'harassment',
      'hate',
      'spam',
      'scam',
      'nudity',
      'violence',
      'other',
    ]),
    details: z.string().trim().max(500).optional(),
    messageId: z.string().uuid().optional(),
    reportedUserId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.messageId) !== Boolean(v.reportedUserId), {
    message: 'Report either a message or a person, not both and not neither',
  });
export type ReportGroupContentDto = z.infer<typeof reportGroupContentSchema>;

export const muteGroupSchema = z.object({
  // Minutes, or null for "until I turn it back on".
  minutes: z.number().int().min(1).max(60 * 24 * 365).nullable().default(null),
});
export type MuteGroupDto = z.infer<typeof muteGroupSchema>;

export const createInviteSchema = z.object({
  expiresInHours: z.number().int().min(1).max(24 * 365).optional(),
  maxUses: z.number().int().min(1).max(100000).optional(),
});
export type CreateInviteDto = z.infer<typeof createInviteSchema>;

export const listGroupsSchema = z.object({
  town: z.string().trim().max(60).optional(),
  interest: z.string().trim().max(60).optional(),
  query: z.string().trim().max(60).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListGroupsDto = z.infer<typeof listGroupsSchema>;
