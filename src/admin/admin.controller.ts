import {
  Body,
  Controller,
  ForbiddenException,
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
import { ReportsService } from '../reports/reports.service';
import { ZodValidationPipe } from '../common/zod-validation.pipe';
import {
  listReportsSchema,
  resolveReportSchema,
  type ListReportsDto,
  type ResolveReportDto,
} from '../reports/reports.dto';

/**
 * The moderation desk.
 *
 * Authorisation is a column on `users` that only SQL can set — there is no
 * endpoint anywhere that grants it, so "become an admin" is not a request an
 * attacker can make. Every route re-checks it; the panel hiding a button is a
 * convenience, never the control.
 */
@UseGuards(FirebaseAuthGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly usersService: UsersService,
    private readonly reportsService: ReportsService,
  ) {}

  private async requireAdmin(firebaseUser: { uid: string }) {
    const me = await this.usersService.findOrCreateByFirebaseUid(firebaseUser);
    if (!me.isAdmin) throw new ForbiddenException('This account is not an admin');
    return me;
  }

  /** What the panel calls first, to decide whether to render at all. */
  @Get('me')
  async whoAmI(@CurrentUser() firebaseUser: { uid: string }) {
    const me = await this.usersService.findOrCreateByFirebaseUid(firebaseUser);
    return {
      id: me.id,
      displayName: me.displayName,
      isAdmin: me.isAdmin,
    };
  }

  @Get('overview')
  async overview(@CurrentUser() firebaseUser: { uid: string }) {
    await this.requireAdmin(firebaseUser);
    return this.reportsService.overview();
  }

  @Get('reports')
  async reports(
    @CurrentUser() firebaseUser: { uid: string },
    @Query(new ZodValidationPipe(listReportsSchema)) query: ListReportsDto,
  ) {
    await this.requireAdmin(firebaseUser);
    return this.reportsService.list(query);
  }

  @Post('reports/:id/resolve')
  async resolve(
    @CurrentUser() firebaseUser: { uid: string },
    @Param('id', ParseUUIDPipe) reportId: string,
    @Body(new ZodValidationPipe(resolveReportSchema)) body: ResolveReportDto,
  ) {
    const me = await this.requireAdmin(firebaseUser);
    return this.reportsService.resolve(reportId, me.id, body);
  }
}
