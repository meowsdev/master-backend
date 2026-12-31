import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { USER_PRESENCE } from '../chat/user-presence';
import { ProfileVisitScheduler } from './profile-visit.scheduler';
import { ProfileVisitService } from './profile-visit.service';
import { ProfileVisitStatsService } from './profile-visit-stats.service';
import { PartnerMarketingController } from './partner-marketing.controller';
import { PartnerPageService } from './partner-page.service';

/** The partner's public page, their share link, and what the link brings in (owner, 2026-12-31). */
@Module({
  // ChatModule only for the gateway's presence: the page says whether the partner can answer right now.
  imports: [PrismaModule, ChatModule],
  controllers: [PartnerMarketingController],
  providers: [
    PartnerPageService,
    ProfileVisitService,
    ProfileVisitStatsService,
    ProfileVisitScheduler,
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
  exports: [PartnerPageService],
})
export class PartnerMarketingModule {}
