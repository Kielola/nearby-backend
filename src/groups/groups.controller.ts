import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { FirebaseAuthGuard } from '../auth/firebase-auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import { UsersService } from '../users/users.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import { GroupsService } from './groups.service';
import {
  createGroupSchema,
  CreateGroupDto,
  listGroupsSchema,
  ListGroupsDto,
  listGroupMessagesSchema,
  ListGroupMessagesDto,
  muteGroupSchema,
  MuteGroupDto,
  postGroupMessageSchema,
  PostGroupMessageDto,
  reportGroupContentSchema,
  ReportGroupContentDto,
  createInviteSchema,
  CreateInviteDto,
} from './groups.dto';

@UseGuards(FirebaseAuthGuard)
@Controller('groups')
export class GroupsController {
  constructor(
    private readonly groups: GroupsService,
    private readonly usersService: UsersService,
  ) {}

  private async me(firebaseUser: { uid: string }) {
    return this.usersService.findOrCreateByFirebaseUid(firebaseUser);
  }

  // ── discovery ────────────────────────────────────────────────────────────

  @Get()
  async list(
    @CurrentUser() firebaseUser: { uid: string },
    @Query(new ZodValidationPipe(listGroupsSchema)) query: ListGroupsDto,
  ) {
    await this.me(firebaseUser);
    return this.groups.listGroups(query);
  }

  @Get('mine')
  async mine(@CurrentUser() firebaseUser: { uid: string }) {
    const me = await this.me(firebaseUser);
    return this.groups.listMyGroups(me.id);
  }

  /**
   * Unread counts for the tab badge.
   *
   * Declared BEFORE '@Get(':slug')' on purpose: Nest matches routes in
   * declaration order, so a ":slug" handler placed first would swallow
   * "unread" and try to look up a group called "unread".
   */
  @Get('unread')
  async unread(@CurrentUser() firebaseUser: { uid: string }) {
    const me = await this.me(firebaseUser);
    return this.groups.unreadSummary(me.id);
  }

  @Get(':slug')
  async bySlug(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('slug') slug: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.getGroupBySlug(slug, me.id);
  }

  @Post()
  async create(
    @CurrentUser() firebaseUser: { uid: string },
    @Body(new ZodValidationPipe(createGroupSchema)) body: CreateGroupDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.createGroup(me.id, body);
  }

  // ── membership ───────────────────────────────────────────────────────────

  @Post(':id/join')
  async join(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.joinGroup(groupId, me.id);
  }

  @Post('invites/:token/join')
  async joinByInvite(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('token') token: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.joinByInviteToken(token, me.id);
  }

  @Post(':id/leave')
  async leave(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.leaveGroup(groupId, me.id);
  }

  @Post(':id/read')
  async read(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.markRead(groupId, me.id);
  }

  @Post(':id/mute')
  async mute(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Body(new ZodValidationPipe(muteGroupSchema)) body: MuteGroupDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.setMuted(groupId, me.id, body.minutes);
  }

  @Get(':id/members')
  async members(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.listMembers(
      groupId,
      me.id,
      limit ? Number(limit) : 50,
      offset ? Number(offset) : 0,
    );
  }

  @Delete(':id/members/:userId')
  async removeMember(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.removeMember(groupId, me.id, userId);
  }

  // ── messages ─────────────────────────────────────────────────────────────

  @Get(':id/messages')
  async messages(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Query(new ZodValidationPipe(listGroupMessagesSchema))
    query: ListGroupMessagesDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.listMessages(groupId, me.id, query);
  }

  @Post(':id/messages')
  async postMessage(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Body(new ZodValidationPipe(postGroupMessageSchema))
    body: PostGroupMessageDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.postMessage(groupId, me.id, body);
  }

  @Delete(':id/messages/:messageId')
  async deleteMessage(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Param('messageId', ParseUUIDPipe) messageId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.deleteMessage(groupId, me.id, messageId);
  }

  // ── reports & invites ────────────────────────────────────────────────────

  @Post(':id/reports')
  async report(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Body(new ZodValidationPipe(reportGroupContentSchema))
    body: ReportGroupContentDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.report(groupId, me.id, body);
  }

  @Post(':id/invites')
  async createInvite(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Body(new ZodValidationPipe(createInviteSchema)) body: CreateInviteDto,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.createInvite(
      groupId,
      me.id,
      body.expiresInHours,
      body.maxUses,
    );
  }

  @Delete(':id/invites/:inviteId')
  async revokeInvite(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) groupId: string,
    @Param('inviteId', ParseUUIDPipe) inviteId: string,
  ) {
    const me = await this.me(firebaseUser);
    return this.groups.revokeInvite(groupId, me.id, inviteId);
  }
}
