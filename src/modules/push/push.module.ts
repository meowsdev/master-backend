import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { PushController, PushKeyController } from './push.controller';
import { PUSH_SENDER } from './push-sender';
import { PushService } from './push.service';

/**
 * Notifications that reach a person with the app closed. Imported by whatever has news to tell; it imports
 * nothing but Prisma itself, so there is no circle back to chat.
 */
@Module({
  imports: [PrismaModule],
  controllers: [PushKeyController, PushController],
  providers: [PushService, { provide: PUSH_SENDER, useExisting: PushService }],
  exports: [PushService, PUSH_SENDER],
})
export class PushModule {}
