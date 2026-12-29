import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { CounselorMay } from '../auth/counselor-permissions';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { UserRole } from '@prisma/client';
import { assertNotOfficeStaff } from './office-staff';
import {
  AdminCustomOrderDto,
  QuotationOrderDto,
  AdminPlaceCartOrderDto,
  AdminPlaceOrderDto,
  ClientCustomOrderDto,
  ClientLookupQueryDto,
  PlaceCartOrderDto,
  PlaceOrderDto,
  QuoteCartDto,
  QuoteOrderDto,
} from './dto/place-order.dto';
import { OrderPlacementService } from './order-placement.service';
import type { AuthenticatedRequest } from '../../common/actor';
import { Auth } from '../auth/decorators/auth.decorator';

@ApiTags('Order placement')
@Controller('order-placement')
export class OrderPlacementController {
  constructor(private readonly placement: OrderPlacementService) {}

  @Get('catalog')
  @ApiOperation({
    summary:
      'Main services, their sub-services, prices, quantities and questions',
  })
  getCatalog() {
    return this.placement.getCatalog();
  }

  @Post('quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Price of a selection, without placing an order' })
  quote(@Body() dto: QuoteOrderDto) {
    return this.placement.quote(dto);
  }

  @Post('cart/quote')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Price of a cart (options of one main service), without placing an order',
  })
  quoteCart(@Body() dto: QuoteCartDto) {
    return this.placement.quoteCart(dto);
  }

  @Post('cart')
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Place a cart as one order; the price is computed on the server',
  })
  async placeCart(
    @Body() dto: PlaceCartOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    assertNotOfficeStaff(req.user);
    // A digital package is paid for first: it comes through payment-gateway/digital/start, never from here.
    await this.placement.assertNotDigital({ categoryId: dto.categoryId });
    return this.placement.placeCartOrder(dto, req.user);
  }

  @Post('custom')
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Client custom order: no price until the partner visits and the client accepts a quote',
  })
  placeCustom(
    @Body() dto: ClientCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    assertNotOfficeStaff(req.user);
    /*
     * A custom digital request needs no payment to start (owner, 2026-12-29): the order is placed, the client and
     * the partner talk the work over in the chat, and the money is asked for once a price is agreed. Only a
     * digital *package* is paid for before it exists, through payment-gateway/digital/start.
     */
    return this.placement.placeClientCustomOrder(dto, req.user);
  }

  @Post()
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Place an order; the price is computed on the server',
  })
  async place(@Body() dto: PlaceOrderDto, @Req() req: AuthenticatedRequest) {
    assertNotOfficeStaff(req.user);
    await this.placement.assertNotDigital({ serviceId: dto.serviceId });
    return this.placement.placeOrder(dto, req.user);
  }

  @CounselorMay('canCreateOrders')
  @Get('admin/client')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @ApiOperation({
    summary:
      "ADMIN: who this number is, with the client's name and last place, to fill the New order form",
  })
  lookupClient(@Query() query: ClientLookupQueryDto) {
    return this.placement.lookupClient(query.phone);
  }

  @CounselorMay('canCreateOrders')
  @Post('admin/custom')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'ADMIN: order a service that is not in the catalog (typed main service, sub-service, details, price)',
  })
  async placeCustomForClient(
    @Body() dto: AdminCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCustomOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @CounselorMay('canIssueQuotations')
  @Post('admin/quotation')
  @Auth([UserRole.ADMIN])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'ADMIN: Quotation: a custom order made with its first price (item by item), offered to partners; the client accepts the price in the order chat',
  })
  async placeQuotationForClient(
    @Body() dto: QuotationOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeQuotationOrder(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @CounselorMay('canCreateOrders')
  @Post('admin/cart')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'ADMIN: order a cart of options for a client by phone number (name optional)',
  })
  async placeCartForClient(
    @Body() dto: AdminPlaceCartOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCartOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @CounselorMay('canCreateOrders')
  @Post('admin')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'ADMIN: place an order for a client by phone number',
  })
  async placeForClient(
    @Body() dto: AdminPlaceOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  /*
   * A partner books for their own client by phone number, with the same forms as an admin. The order is
   * theirs at once (never offered to other partners) and is charged by the admin's partner-order rule.
   * There is no client lookup for partners: they must not read other people's names and addresses.
   */
  // A specialist uses it too: the order is their partner's, with the specialist on it (originFor).
  @Post('partner/custom')
  @Auth([UserRole.PARTNER, UserRole.SPECIALIST])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "PARTNER / SPECIALIST: own order (a specialist's goes to their partner) for a service not in the catalog",
  })
  async partnerPlaceCustom(
    @Body() dto: AdminCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCustomOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  // A specialist uses it too, like partner/custom: the order is their partner's, with the specialist on it.
  @Post('partner/quotation')
  @Auth([UserRole.PARTNER, UserRole.SPECIALIST])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "PARTNER / SPECIALIST: Quotation: own custom order made with its first price (a specialist's goes to their partner); the client accepts the price in the order chat",
  })
  async partnerPlaceQuotation(
    @Body() dto: QuotationOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeQuotationOrder(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @Post('partner/cart')
  @Auth([UserRole.PARTNER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'PARTNER: own order of a cart for a client by phone number',
  })
  async partnerPlaceCart(
    @Body() dto: AdminPlaceCartOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCartOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @Post('partner')
  @Auth([UserRole.PARTNER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'PARTNER: own order for a client by phone number',
  })
  async partnerPlace(
    @Body() dto: AdminPlaceOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeOrderForClient(
      dto,
      await this.placement.originFor(req.user),
    );
  }
}
