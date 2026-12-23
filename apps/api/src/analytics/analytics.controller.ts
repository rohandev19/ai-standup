import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AnalyticsService } from './analytics.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { WorkspaceMembershipGuard } from '../common/guards/workspace-membership.guard';
import { Roles } from '../common/decorators/roles.decorator';
import { DaysQueryDto } from '../common/dto/days-query.dto';

@UseGuards(JwtAuthGuard, WorkspaceMembershipGuard)
@Roles('OWNER', 'ADMIN') // Only Owner/Admin can see team analytics per tasks.md 10.1
@Controller('analytics')
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get(':workspaceId/submission-rate')
  async getSubmissionRate(
    @Param('workspaceId') workspaceId: string,
    @Query() { days }: DaysQueryDto,
  ) {
    return this.analyticsService.getSubmissionRate(workspaceId, days);
  }

  @Get(':workspaceId/blocker-trend')
  async getBlockerTrend(
    @Param('workspaceId') workspaceId: string,
    @Query() { days }: DaysQueryDto,
  ) {
    return this.analyticsService.getBlockerTrend(workspaceId, days);
  }

  @Get(':workspaceId/member-streaks')
  async getMemberStreaks(@Param('workspaceId') workspaceId: string) {
    return this.analyticsService.getMemberStreaks(workspaceId);
  }

  @Get(':workspaceId/health')
  async getHealthScore(@Param('workspaceId') workspaceId: string) {
    return this.analyticsService.getHealthScore(workspaceId);
  }
}
