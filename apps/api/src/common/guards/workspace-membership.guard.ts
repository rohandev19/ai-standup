import {
  Injectable,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { Prisma, WorkspaceRole } from '@prisma/client';

@Injectable()
export class WorkspaceMembershipGuard implements CanActivate {
  private readonly logger = new Logger(WorkspaceMembershipGuard.name);

  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const requiredRoles = this.reflector.getAllAndOverride<WorkspaceRole[]>(
      ROLES_KEY,
      [context.getHandler(), context.getClass()],
    );

    const request = context.switchToHttp().getRequest();
    const user = request.user;

    if (!user) {
      throw new ForbiddenException('Authentication required');
    }

    const workspaceId = request.params?.workspaceId || request.params?.id;
    if (!workspaceId) {
      throw new BadRequestException('workspaceId is missing from request');
    }

    // Verify membership
    const membership = await this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId, userId: user.id },
      },
    });

    if (!membership || !membership.isActive) {
      await this.recordViolation(request, workspaceId, {
        reason: 'unauthorized_access_attempt',
      });
      throw new ForbiddenException('You do not have access to this workspace');
    }

    // Check role if specified
    if (requiredRoles && requiredRoles.length > 0) {
      if (!requiredRoles.includes(membership.role)) {
        await this.recordViolation(request, workspaceId, {
          reason: 'insufficient_role',
          requiredRoles,
          actualRole: membership.role,
        });
        throw new ForbiddenException(
          'You do not have the required role in this workspace',
        );
      }
    }

    // Attach membership to request for downstream usage
    request.workspaceMembership = membership;

    return true;
  }

  /** The answer stays 403 when this fails, e.g. because the workspace id does not exist. */
  private async recordViolation(
    request: any,
    workspaceId: string,
    details: Prisma.InputJsonObject,
  ) {
    try {
      await this.prisma.auditLog.create({
        data: {
          workspaceId,
          userId: request.user.id,
          action: 'SECURITY_VIOLATION',
          entityType: 'Workspace',
          entityId: workspaceId,
          metadataJson: {
            ...details,
            path: request.route?.path || request.url,
            method: request.method,
          },
        },
      });
    } catch (error) {
      this.logger.warn(
        `Access refused but not in the audit log: user ${request.user.id}, workspace ${workspaceId}: ${(error as Error).message}`,
      );
    }
  }
}
