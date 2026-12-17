import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { ContactPrivacyInterceptor } from './common/contact-privacy.interceptor';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware';
import { ConfigModule } from '@nestjs/config';
import { ScheduleModule } from '@nestjs/schedule';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './modules/auth/auth.module';
import { RedisModule } from './redis/redis.module';
import { ServiceModule } from './modules/services/services.module';
import { ChatModule } from './modules/chat/chat.module';
import { SupportChatModule } from './modules/support-chat/support-chat.module';
import { PartnerServiceAreasModule } from './modules/partner-service-areas/partner-service-areas.module';
import { PublicProfileModule } from './modules/public-profile/public-profile.module';
import { AdminMembersModule } from './modules/admin-members/admin-members.module';
import { AdminStaffModule } from './modules/admin-staff/admin-staff.module';
import { OrderAssignmentModule } from './modules/order-assignment/order-assignment.module';
import { OrderSpecialistModule } from './modules/order-specialist/order-specialist.module';
import { UserAddressModule } from './modules/user-address/user-address.module';
import { SpecialistProfileModule } from './modules/specialist-profile/specialist-profile.module';
import { PartnerKycModule } from './modules/partner-kyc/partner-kyc.module';
import { ServiceAssigneeModule } from './modules/service-assignee/service-assignee.module';
import { ActiveChatSlotModule } from './modules/active-chat-slot/active-chat-slot.module';
import { ClientRetentionModule } from './modules/client-retention/client-retention.module';
import { OrdersModule } from './modules/orders/orders.module';
import { OrderCounselorModule } from './modules/order-counselor/order-counselor.module';
import { OrderPlacementModule } from './modules/order-placement/order-placement.module';
import { PlatformSettingsModule } from './modules/platform-settings/platform-settings.module';
import { CompanyProfileModule } from './modules/company-profile/company-profile.module';
import { OrderConfirmFlowModule } from './modules/order-confirm-flow/order-confirm-flow.module';
import { UnservedOrderRequestsModule } from './modules/unserved-order-requests/unserved-order-requests.module';
import { PartnerTermsModule } from './modules/partner-terms/partner-terms.module';
import { SitePagesModule } from './modules/site-pages/site-pages.module';
import { UploadsModule } from './modules/uploads/uploads.module';
import { OrderPaymentTipModule } from './modules/order-payment-tip/order-payment-tip.module';
import { OrderExtraChargeModule } from './modules/order-extra-charge/order-extra-charge.module';
import { OrderExpenseClaimModule } from './modules/order-expense-claim/order-expense-claim.module';
import { OrderCompletionModule } from './modules/order-completion/order-completion.module';
import { AdminDirectoryModule } from './modules/admin-directory/admin-directory.module';
import { OrderAdvancePaymentModule } from './modules/order-advance-payment/order-advance-payment.module';
import { PaymentGatewayModule } from './modules/payment-gateway/payment-gateway.module';
import { ManualPaymentModule } from './modules/manual-payment/manual-payment.module';
import { ClientRatingModule } from './modules/client-rating/client-rating.module';
import { PartnerWalletModule } from './modules/partner-wallet/partner-wallet.module';
import { ServiceRevisionModule } from './modules/service-revision/service-revision.module';
import { PartnerReviewModule } from './modules/partner-review/partner-review.module';
import { ChatAuditLogModule } from './modules/chat-audit-log/chat-audit-log.module';
import { CounselorAuditLogModule } from './modules/counselor-audit-log/counselor-audit-log.module';
import { PartnerLevelingModule } from './modules/partner-leveling/partner-leveling.module';
import { LegalEscalationModule } from './modules/legal-escalation/legal-escalation.module';
import { LocationsModule } from './modules/locations/locations.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { OrderQuoteModule } from './modules/order-quote/order-quote.module';
import { OrderDeliveryModule } from './modules/order-delivery/order-delivery.module';
import { OrderScheduleChangeModule } from './modules/order-schedule-change/order-schedule-change.module';
import { OrderTimingModule } from './modules/order-timing/order-timing.module';
import { BroadcastModule } from './modules/broadcast/broadcast.module';
import { WelcomeBannerModule } from './modules/welcome-banner/welcome-banner.module';
import { AdminRequestsModule } from './modules/admin-requests/admin-requests.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { CallsModule } from './modules/calls/calls.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ScheduleModule.forRoot(),
    PrismaModule,
    RedisModule,
    AuthModule,
    ServiceModule,
    CatalogModule,
    OrderQuoteModule,
    OrderTimingModule,
    OrderDeliveryModule,
    OrderScheduleChangeModule,
    BroadcastModule,
    WelcomeBannerModule,
    AdminRequestsModule,
    NotificationsModule,
    ChatModule,
    SupportChatModule,
    CallsModule,
    PartnerServiceAreasModule,
    PublicProfileModule,
    AdminMembersModule,
    AdminStaffModule,
    OrderAssignmentModule,
    OrderSpecialistModule,
    UserAddressModule,
    SpecialistProfileModule,
    PartnerKycModule,
    ServiceAssigneeModule,
    ActiveChatSlotModule,
    ClientRetentionModule,
    OrdersModule,
    OrderCounselorModule,
    OrderPlacementModule,
    PlatformSettingsModule,
    CompanyProfileModule,
    UnservedOrderRequestsModule,
    OrderConfirmFlowModule,
    PartnerTermsModule,
    SitePagesModule,
    UploadsModule,
    OrderPaymentTipModule,
    OrderExtraChargeModule,
    OrderExpenseClaimModule,
    OrderCompletionModule,
    AdminDirectoryModule,
    OrderAdvancePaymentModule,
    PaymentGatewayModule,
    ManualPaymentModule,
    ClientRatingModule,
    PartnerWalletModule,
    ServiceRevisionModule,
    PartnerReviewModule,
    ChatAuditLogModule,
    CounselorAuditLogModule,
    PartnerLevelingModule,
    LegalEscalationModule,
    LocationsModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_INTERCEPTOR, useClass: ContactPrivacyInterceptor },
    /*
     * Catches what the services did not: an HttpException still answers exactly as before, anything
     * else stops leaking Prisma's table and column names to the caller. See all-exceptions.filter.ts.
     */
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule implements NestModule {
  /** The one place middleware is registered. Runs before the guards, so its timer covers them. */
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
