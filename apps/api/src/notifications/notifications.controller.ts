import {
  Controller,
  Get,
  Patch,
  Post,
  Param,
  Query,
  UseGuards,
  Req,
} from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { JwtAuthGuard } from '../common/guards/jwt-auth.guard';
import { PageQueryDto } from '../common/dto/page-query.dto';

@UseGuards(JwtAuthGuard)
@Controller('users/me/notifications')
export class NotificationsController {
  constructor(private readonly notificationsService: NotificationsService) {}

  @Get()
  async getNotifications(
    @Req() req: { user: { id: string; sub?: string } },
    @Query('isRead') isRead: string | undefined,
    @Query() { page, limit }: PageQueryDto,
  ) {
    const isReadBool =
      isRead === 'true' ? true : isRead === 'false' ? false : undefined;
    const userId = req.user.id || req.user.sub || '';

    return this.notificationsService.getUserNotifications(
      userId,
      isReadBool,
      limit,
      (page - 1) * limit,
    );
  }

  @Patch(':id/read')
  async markAsRead(
    @Req() req: { user: { id: string; sub?: string } },
    @Param('id') id: string,
  ) {
    const userId = req.user.id || req.user.sub || '';
    return this.notificationsService.markAsRead(userId, id);
  }

  @Post('read-all')
  async markAllAsRead(@Req() req: { user: { id: string; sub?: string } }) {
    const userId = req.user.id || req.user.sub || '';
    return this.notificationsService.markAllAsRead(userId);
  }
}
