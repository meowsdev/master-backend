import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { PrismaService } from '../../prisma/prisma.service';
import { partnerAccountWhere } from '../partner-kyc/kyc-rules';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Admin')
@Auth()
@Controller('admin')
export class AdminDirectoryController {
  constructor(private readonly prisma: PrismaService) {}

  /** Every partner with their standing: level, rating, what they owe, KYC state. Read-only. */
  @CounselorMay('canAssignOrders', 'canViewMemberDetails', 'canChatWithMembers')
  @Get('partners')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'ADMIN: list partners with level, rating, wallet and KYC status',
  })
  async partners() {
    const partners = await this.prisma.partnerProfile.findMany({
      // Only accounts that really are partners (on their partner or their client side right now), and clients
      // who applied to be one, so their KYC can be reviewed. A stray profile row on a plain client is not listed.
      where: partnerAccountWhere(),
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        companyName: true,
        rating: true,
        level: true,
        totalCompletedOrders: true,
        isAvailable: true,
        walletBalance: true,
        isBlockedForNegative: true,
        kyc: { select: { status: true } },
        user: {
          select: {
            id: true,
            name: true,
            username: true,
            mobileNumber: true,
            status: true,
            profilePhoto: true,
          },
        },
        _count: { select: { orders: true } },
      },
    });
    return partners.map(({ walletBalance, ...partner }) => ({
      ...partner,
      // A negative wallet is what the partner owes the platform.
      dueAmount: Number(walletBalance) < 0 ? -Number(walletBalance) : 0,
    }));
  }
}
