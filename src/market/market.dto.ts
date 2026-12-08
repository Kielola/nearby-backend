import { z } from 'zod';

export const listListingsSchema = z.object({
  query: z.string().trim().max(80).optional(),
  category: z.string().trim().max(40).optional(),
  town: z.string().trim().max(60).optional(),

  // Caller's position. When present, every row comes back with a distance.
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
  maxKm: z.coerce.number().min(0.1).max(500).optional(),

  // A seller looking at their own shelf. Their sold and hidden listings come
  // back too — the public grid only ever shows what is still for sale.
  mine: z.enum(['1', 'true']).optional(),

  limit: z.coerce.number().int().min(1).max(50).default(20),
  // Cursor is the createdAt of the oldest listing already held.
  before: z.string().datetime().optional(),
});
export type ListListingsDto = z.infer<typeof listListingsSchema>;

export const createListingSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).optional(),
  // Kobo. Integer, so no price ever gains a floating-point tail.
  priceKobo: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  isNegotiable: z.boolean().default(true),
  category: z.string().trim().max(40).optional(),
  condition: z.enum(['new', 'used']).default('used'),
  town: z.string().trim().max(60).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  // Cloudinary URLs. Capped because a listing with 40 photos is a mistake, not
  // an advert.
  photos: z.array(z.string().url().max(500)).max(8).default([]),
});
export type CreateListingDto = z.infer<typeof createListingSchema>;

export const updateListingSchema = z.object({
  title: z.string().trim().min(3).max(120).optional(),
  description: z.string().trim().max(2000).optional(),
  priceKobo: z.number().int().min(0).max(1_000_000_000).nullable().optional(),
  isNegotiable: z.boolean().optional(),
  category: z.string().trim().max(40).optional(),
  condition: z.enum(['new', 'used']).optional(),
  status: z.enum(['active', 'sold', 'hidden']).optional(),
  photos: z.array(z.string().url().max(500)).max(8).optional(),
});
export type UpdateListingDto = z.infer<typeof updateListingSchema>;

/** Digits only, country code included. "0803 123 4567" -> "2348031234567". */
export const whatsappPhoneSchema = z
  .string()
  .trim()
  .transform((raw) => raw.replace(/[^0-9]/g, ''))
  .transform((digits) => {
    // 0803… (11 digits) is how Nigeria writes a local number; WhatsApp needs
    // the country code. Anything already international is left alone.
    if (digits.length === 11 && digits.startsWith('0')) return `234${digits.slice(1)}`;
    if (digits.length === 10) return `234${digits}`;
    return digits;
  })
  .refine((digits) => digits.length >= 10 && digits.length <= 15, {
    message: 'That does not look like a phone number',
  });

export const upsertVendorSchema = z.object({
  displayName: z.string().trim().min(2).max(60),
  /** Where buyers reach this seller. Powers the "Message on WhatsApp" button. */
  whatsappPhone: whatsappPhoneSchema.optional(),
  about: z.string().trim().max(500).optional(),
  avatarUrl: z.string().url().max(500).optional(),
  town: z.string().trim().max(60).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
});
export type UpsertVendorDto = z.infer<typeof upsertVendorSchema>;

export const createCommentSchema = z.object({
  body: z.string().trim().min(1).max(1000),
});
export type CreateCommentDto = z.infer<typeof createCommentSchema>;

export const createReviewSchema = z.object({
  // 1–5 only. No half stars, no zero: an unrated seller stays unrated.
  rating: z.number().int().min(1).max(5),
  body: z.string().trim().max(1000).optional(),
  listingId: z.string().uuid().optional(),
});
export type CreateReviewDto = z.infer<typeof createReviewSchema>;

export const listCommentsSchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(20),
  before: z.string().datetime().optional(),
});
export type ListCommentsDto = z.infer<typeof listCommentsSchema>;

export const createPostSchema = z
  .object({
    caption: z.string().trim().max(1000).optional(),
    mediaUrl: z.string().url().max(500).optional(),
    mediaType: z.enum(['image', 'video']).optional(),
    listingId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.caption?.length) || Boolean(v.mediaUrl), {
    message: 'A post needs a caption or a photo',
  });
export type CreatePostDto = z.infer<typeof createPostSchema>;

export const listPostsSchema = z.object({
  scope: z.enum(['all', 'following', 'vendor']).default('all'),
  vendorId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(30).default(12),
  before: z.string().datetime().optional(),
});
export type ListPostsDto = z.infer<typeof listPostsSchema>;

export const postCommentSchema = z.object({
  body: z.string().trim().min(1).max(500),
});
export type PostCommentDto = z.infer<typeof postCommentSchema>;
