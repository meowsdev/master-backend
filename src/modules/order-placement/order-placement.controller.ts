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
  CustomerCustomOrderDto,
  CustomerLookupQueryDto,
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
  placeCart(@Body() dto: PlaceCartOrderDto, @Req() req: AuthenticatedRequest) {
    assertNotOfficeStaff(req.user);
    return this.placement.placeCartOrder(dto, req.user);
  }

  @Post('custom')
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'Customer custom order: no price until the provider visits and the customer accepts a quote',
  })
  placeCustom(
    @Body() dto: CustomerCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    assertNotOfficeStaff(req.user);
    return this.placement.placeCustomerCustomOrder(dto, req.user);
  }

  @Post()
  @Auth()
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Place an order; the price is computed on the server',
  })
  place(@Body() dto: PlaceOrderDto, @Req() req: AuthenticatedRequest) {
    assertNotOfficeStaff(req.user);
    return this.placement.placeOrder(dto, req.user);
  }

  @CounselorMay('canCreateOrders')
  @Get('admin/customer')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @ApiOperation({
    summary:
      "ADMIN: who this number is, with the customer's name and last place, to fill the New order form",
  })
  lookupCustomer(@Query() query: CustomerLookupQueryDto) {
    return this.placement.lookupCustomer(query.phone);
  }

  @CounselorMay('canCreateOrders')
  @Post('admin/custom')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      'ADMIN: order a service that is not in the catalog (typed main service, sub-service, details, price)',
  })
  async placeCustomForCustomer(
    @Body() dto: AdminCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCustomOrderForCustomer(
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
      'ADMIN: Quotation: a custom order made with its first price (item by item), offered to providers; the customer accepts the price in the order chat',
  })
  async placeQuotationForCustomer(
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
      'ADMIN: order a cart of options for a customer by phone number (name optional)',
  })
  async placeCartForCustomer(
    @Body() dto: AdminPlaceCartOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCartOrderForCustomer(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @CounselorMay('canCreateOrders')
  @Post('admin')
  @Auth([UserRole.ADMIN, UserRole.MANAGER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'ADMIN: place an order for a customer by phone number',
  })
  async placeForCustomer(
    @Body() dto: AdminPlaceOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeOrderForCustomer(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  /*
   * A provider books for their own customer by phone number, with the same forms as an admin. The order is
   * theirs at once (never offered to other providers) and is charged by the admin's provider-order rule.
   * There is no customer lookup for providers: they must not read other people's names and addresses.
   */
  // A technician uses it too: the order is their provider's, with the technician on it (originFor).
  @Post('provider/custom')
  @Auth([UserRole.PROVIDER, UserRole.TECHNICIAN])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "PROVIDER / TECHNICIAN: own order (a technician's goes to their provider) for a service not in the catalog",
  })
  async providerPlaceCustom(
    @Body() dto: AdminCustomOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCustomOrderForCustomer(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  // A technician uses it too, like provider/custom: the order is their provider's, with the technician on it.
  @Post('provider/quotation')
  @Auth([UserRole.PROVIDER, UserRole.TECHNICIAN])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary:
      "PROVIDER / TECHNICIAN: Quotation: own custom order made with its first price (a technician's goes to their provider); the customer accepts the price in the order chat",
  })
  async providerPlaceQuotation(
    @Body() dto: QuotationOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeQuotationOrder(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @Post('provider/cart')
  @Auth([UserRole.PROVIDER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'PROVIDER: own order of a cart for a customer by phone number',
  })
  async providerPlaceCart(
    @Body() dto: AdminPlaceCartOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeCartOrderForCustomer(
      dto,
      await this.placement.originFor(req.user),
    );
  }

  @Post('provider')
  @Auth([UserRole.PROVIDER])
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'PROVIDER: own order for a customer by phone number',
  })
  async providerPlace(
    @Body() dto: AdminPlaceOrderDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.placement.placeOrderForCustomer(
      dto,
      await this.placement.originFor(req.user),
    );
  }
}
