import {
  Body,
  Controller,
  Get,
  Param,
  Put,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { Roles } from '../auth/decorators/roles.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { SaveSitePageDto } from './dto/site-page.dto';
import { SitePagesService } from './site-pages.service';

/** Public: for showing the pages on the website (where they show is decided later). */
@ApiTags('Site pages')
@Controller('site-pages')
export class SitePagesController {
  constructor(private readonly pages: SitePagesService) {}

  @Get(':key')
  @ApiOperation({
    summary:
      'Public: one information page (ABOUT, CONTACT, TERMS, PRIVACY, REFUND, DELIVERY, DELETE_ACCOUNT); null if not written yet',
  })
  get(@Param('key') key: string) {
    return this.pages.get(key);
  }
}

/** Admin: write the pages (Settings). */
@ApiTags('Site pages')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller('admin/site-pages')
export class SitePagesAdminController {
  constructor(private readonly pages: SitePagesService) {}

  @Get()
  @ApiOperation({
    summary: 'ADMIN: every information page and whether it was saved',
  })
  list() {
    return this.pages.list();
  }

  @Get(':key')
  @ApiOperation({
    summary: 'ADMIN: one information page as saved (null if never saved)',
  })
  get(@Param('key') key: string) {
    return this.pages.get(key);
  }

  @Put(':key')
  @ApiOperation({ summary: 'ADMIN: save an information page (the whole page)' })
  save(
    @Param('key') key: string,
    @Body() dto: SaveSitePageDto,
    @Req() req: { user: { id: string } },
  ) {
    return this.pages.save(key, dto, req.user.id);
  }
}
