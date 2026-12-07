import { Controller, Get, HttpCode, HttpStatus, UseGuards } from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { PrismaService } from '../../prisma/prisma.service';
import { providerAccountWhere } from '../provider-kyc/kyc-rules';

@ApiTags('Admin')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Controller('admin')
export class AdminDirectoryController {
  constructor(private readonly prisma: PrismaService) {}

  /** Every provider with their standing: level, rating, what they owe, KYC state. Read-only. */
  @CounselorMay('canAssignOrders', 'canViewMemberDetails', 'canChatWithMembers')
  @Get('providers')
  @Roles(UserRole.ADMIN, UserRole.MANAGER)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'ADMIN: list providers with level, rating, wallet and KYC status' })
  async providers() {
    const providers = await this.prisma.providerProfile.findMany({
      // Only accounts that really are providers (on their provider or their customer side right now), and customers
      // who applied to be one, so their KYC can be reviewed. A stray profile row on a plain customer is not listed.
      where: providerAccountWhere(),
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
        user: { select: { id: true, name: true, username: true, mobileNumber: true, status: true, profilePhoto: true } },
        _count: { select: { orders: true } },
      },
    });
    return providers.map(({ walletBalance, ...provider }) => ({
      ...provider,
      // A negative wallet is what the provider owes the platform.
      dueAmount: Number(walletBalance) < 0 ? -Number(walletBalance) : 0,
    }));
  }
}
