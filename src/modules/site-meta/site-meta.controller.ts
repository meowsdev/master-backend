import { Body, Controller, Get, Patch, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { SiteMetaService } from './site-meta.service';
import { UpdateSiteMetaDto } from './dto/update-site-meta.dto';
import { Auth } from '../auth/decorators/auth.decorator';

/** Open to anyone, guests included: the web app reads it while building the page a link scraper will read. */
@ApiTags('Site meta')
@Controller('site-meta')
export class SiteMetaController {
  constructor(private readonly meta: SiteMetaService) {}

  @Get()
  @ApiOperation({
    summary:
      'Anyone, guests too: the title, wording and pictures a shared link shows',
  })
  get() {
    return this.meta.get();
  }
}

@ApiTags('Site meta')
@Auth([UserRole.ADMIN], 'canEditCompanyProfile')
@Controller('admin/site-meta')
export class AdminSiteMetaController {
  constructor(private readonly meta: SiteMetaService) {}

  @Patch()
  @ApiOperation({
    summary:
      'ADMIN: edit what a shared link shows; a field left out stays, an empty one goes back to the built-in',
  })
  update(@Body() dto: UpdateSiteMetaDto, @Req() req: { user: { id: string } }) {
    return this.meta.update(dto, req.user.id);
  }
}
