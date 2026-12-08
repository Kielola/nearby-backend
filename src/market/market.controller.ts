import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { UsersService } from '../users/users.service';
import { ChatService } from '../chat/chat.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { MarketService } from './market.service';
import {
  createCommentSchema,
  CreateCommentDto,
  createListingSchema,
  CreateListingDto,
  createReviewSchema,
  CreateReviewDto,
  listCommentsSchema,
  ListCommentsDto,
  listListingsSchema,
  ListListingsDto,
  updateListingSchema,
  UpdateListingDto,
  upsertVendorSchema,
  UpsertVendorDto,
  createPostSchema,
  CreatePostDto,
  listPostsSchema,
  ListPostsDto,
  postCommentSchema,
  PostCommentDto,
} from './market.dto';

@UseGuards(FirebaseAuthGuard)
@Controller('market')
export class MarketController {
  constructor(
    private readonly market: MarketService,
    private readonly usersService: UsersService,
    private readonly chatService: ChatService,
  ) {}

  private async me(firebaseUser: { uid: string }) {
    return this.usersService.findOrCreateByFirebaseUid(firebaseUser);
  }

  // ── listings ─────────────────────────────────────────────────────────────

  @Get('listings')
  async list(
    @CurrentUser() firebaseUser: { uid: string },
    @Query(new ZodValidationPipe(listListingsSchema)) query: ListListingsDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.listListings(query, me.id);
  }

  @Get('listings/:id')
  async byId(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.getListing(listingId, me.id);
  }

  @Post('listings')
  async create(
    @CurrentUser() firebaseUser: { uid: string },
    @Body(new ZodValidationPipe(createListingSchema)) body: CreateListingDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.createListing(me.id, body);
  }

  @Patch('listings/:id')
  async update(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
    @Body(new ZodValidationPipe(updateListingSchema)) body: UpdateListingDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.updateListing(listingId, me.id, body);
  }

  @Delete('listings/:id')
  async remove(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.deleteListing(listingId, me.id);
  }

  /**
   * Everything this person has saved.
   *
   * Only listings that are still on the market come back: a saved item the
   * seller has marked sold or taken down would otherwise stay on the shelf
   * forever, looking available when it is not.
   */
  @Get('saved')
  async saved(@CurrentUser() firebaseUser: { uid: string }) {
    const me = await this.me(firebaseUser);
    return this.market.listSaved(me.id);
  }

  @Post('listings/:id/save')
  async save(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.toggleSave(listingId, me.id);
  }

  /**
   * Chat to the seller.
   *
   * Deliberately reuses the existing 1:1 chat rather than opening a second
   * messaging surface: the conversation a buyer starts here is the same thread
   * they will find under Chat, with the same unread counts.
   */
  @Post('listings/:id/contact')
  async contactSeller(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
  ) {
    const me = await this.me(firebaseUser);
    const listing = await this.market.getListing(listingId, me.id);
    if (listing.vendorUserId === me.id) {
      return { conversationId: null, isSelf: true };
    }
    const { conversationId } = await this.chatService.getOrCreateDirectConversation(
      me.id,
      listing.vendorUserId,
    );
    return { conversationId, isSelf: false };
  }

  // ── comments ─────────────────────────────────────────────────────────────

  @Get('listings/:id/comments')
  async comments(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
    @Query(new ZodValidationPipe(listCommentsSchema)) query: ListCommentsDto,
  ) {
    await this.me(firebaseUser);
    return this.market.listComments(listingId, query);
  }

  @Post('listings/:id/comments')
  async comment(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) listingId: string,
    @Body(new ZodValidationPipe(createCommentSchema)) body: CreateCommentDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.addComment(listingId, me.id, body);
  }

  @Delete('comments/:commentId')
  async deleteComment(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('commentId', ParseUUIDPipe) commentId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.deleteComment(commentId, me.id);
  }

  // ── vendors ──────────────────────────────────────────────────────────────

  @Get('vendors/me')
  async myVendor(@CurrentUser() firebaseUser: { uid: string }) {
    const me = await this.me(firebaseUser);
    return this.market.getVendorForUser(me.id);
  }

  @Post('vendors/me')
  async upsertMyVendor(
    @CurrentUser() firebaseUser: { uid: string },
    @Body(new ZodValidationPipe(upsertVendorSchema)) body: UpsertVendorDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.upsertVendor(me.id, body);
  }

  @Get('vendors/:id')
  async vendor(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) vendorId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.getVendorProfile(vendorId, me.id);
  }

  @Get('vendors/:id/reviews')
  async reviews(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) vendorId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    await this.me(firebaseUser);
    return this.market.listReviews(
      vendorId,
      limit ? Number(limit) : 20,
      offset ? Number(offset) : 0,
    );
  }

  @Post('vendors/:id/reviews')
  async review(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) vendorId: string,
    @Body(new ZodValidationPipe(createReviewSchema)) body: CreateReviewDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.upsertReview(vendorId, me.id, body);
  }

  @Post('vendors/:id/follow')
  async follow(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) vendorId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.follow(vendorId, me.id);
  }

  @Delete('vendors/:id/follow')
  async unfollow(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) vendorId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.unfollow(vendorId, me.id);
  }

  // ── seller posts ─────────────────────────────────────────────────────────

  @Get('posts')
  async posts(
    @CurrentUser() firebaseUser: { uid: string },
    @Query(new ZodValidationPipe(listPostsSchema)) query: ListPostsDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.listPosts(me.id, query);
  }

  @Post('posts')
  async createPost(
    @CurrentUser() firebaseUser: { uid: string },
    @Body(new ZodValidationPipe(createPostSchema)) body: CreatePostDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.createPost(me.id, body);
  }

  @Delete('posts/:postId')
  async deletePost(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('postId', ParseUUIDPipe) postId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.deletePost(postId, me.id);
  }

  @Post('posts/:postId/like')
  async likePost(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('postId', ParseUUIDPipe) postId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.togglePostLike(postId, me.id);
  }

  @Get('posts/:postId/comments')
  async postComments(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('postId', ParseUUIDPipe) postId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    await this.me(firebaseUser);
    return this.market.listPostComments(
      postId,
      limit ? Number(limit) : 20,
      offset ? Number(offset) : 0,
    );
  }

  @Post('posts/:postId/comments')
  async commentOnPost(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('postId', ParseUUIDPipe) postId: string,
    @Body(new ZodValidationPipe(postCommentSchema)) body: PostCommentDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.market.addPostComment(postId, me.id, body);
  }
}
