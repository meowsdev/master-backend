import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { ChatModule } from '../chat/chat.module';
import { ChatGateway } from '../chat/chat.gateway';
import { USER_PRESENCE } from '../chat/user-presence';
import { PublicProfileController } from './public-profile.controller';
import { PublicProfileService } from './public-profile.service';

@Module({
  imports: [PrismaModule, ChatModule],
  controllers: [PublicProfileController],
  providers: [
    PublicProfileService,
    { provide: USER_PRESENCE, useExisting: ChatGateway },
  ],
})
export class PublicProfileModule {}
