import { Module } from '@nestjs/common';
import { PrismaModule } from '../../prisma/prisma.module';
import { LocationsModule } from '../locations/locations.module';
import { UnservedOrderRequestsController } from './unserved-order-requests.controller';
import { UnservedOrderRequestsService } from './unserved-order-requests.service';

@Module({
  imports: [PrismaModule, LocationsModule],
  controllers: [UnservedOrderRequestsController],
  providers: [UnservedOrderRequestsService],
  exports: [UnservedOrderRequestsService],
})
export class UnservedOrderRequestsModule {}
