-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('CLIENT', 'PARTNER', 'COUNSELOR', 'SPECIALIST', 'ADMIN', 'HR', 'MANAGER', 'SUPPORT');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'INACTIVE', 'SUSPENDED', 'BANNED');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('MALE', 'FEMALE', 'OTHER');

-- CreateEnum
CREATE TYPE "MessageType" AS ENUM ('TEXT', 'IMAGE', 'VIDEO', 'AUDIO', 'FILE', 'OFFER', 'SYSTEM');

-- CreateEnum
CREATE TYPE "ChatTabCategory" AS ENUM ('SERVICE', 'ORDER', 'SUPPORT');

-- CreateEnum
CREATE TYPE "ChatFlowType" AS ENUM ('CLIENT_PARTNER', 'CLIENT_COUNSELOR', 'CLIENT_SUPPORT');

-- CreateEnum
CREATE TYPE "ChatSlotStatus" AS ENUM ('ACTIVE', 'PAUSED', 'CLOSED');

-- CreateEnum
CREATE TYPE "PaymentMode" AS ENUM ('CASH', 'ONLINE', 'BKASH', 'NAGAD', 'CARD', 'BANK');

-- CreateEnum
CREATE TYPE "ConfirmationStatus" AS ENUM ('PENDING', 'CONFIRMED', 'DISPUTED', 'EXPIRED');

-- CreateEnum
CREATE TYPE "OrderCreator" AS ENUM ('CLIENT', 'PARTNER', 'ADMIN');

-- CreateEnum
CREATE TYPE "OrderStatus" AS ENUM ('PENDING', 'ACCEPTED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED', 'DISPUTED');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('UNPAID', 'PARTIAL', 'PAID', 'REFUNDED');

-- CreateEnum
CREATE TYPE "ServiceKind" AS ENUM ('HOME', 'DIGITAL');

-- CreateEnum
CREATE TYPE "PartnerLevel" AS ENUM ('LEVEL_0', 'LEVEL_1', 'LEVEL_2', 'TOP_RATED');

-- CreateEnum
CREATE TYPE "KycStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "ModerationStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "RevisionStatus" AS ENUM ('REQUESTED', 'ACCEPTED', 'REJECTED', 'COMPLETED');

-- CreateEnum
CREATE TYPE "AuditFlowType" AS ENUM ('CHAT', 'ORDER', 'PAYMENT', 'SYSTEM');

-- CreateEnum
CREATE TYPE "CounselorActionType" AS ENUM ('ASSIGNED', 'REASSIGNED', 'CLOSED', 'NOTE_ADDED');

-- CreateEnum
CREATE TYPE "QuoteStatus" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED', 'REPLACED');

-- CreateEnum
CREATE TYPE "TimeExtensionKind" AS ENUM ('ARRIVAL', 'WORK');

-- CreateEnum
CREATE TYPE "TimeExtensionStatus" AS ENUM ('PENDING', 'ACCEPTED', 'DECLINED', 'AUTO_ACCEPTED');

-- CreateEnum
CREATE TYPE "OrderStatusRequestState" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "PriceUnit" AS ENUM ('FIXED', 'PER_SQFT', 'PER_UNIT');

-- CreateEnum
CREATE TYPE "ExtraChargeStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- CreateEnum
CREATE TYPE "OfferStatus" AS ENUM ('OFFERED', 'ACCEPTED', 'DECLINED', 'EXPIRED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "OrderReassignmentState" AS ENUM ('OFFERED', 'DONE', 'CLOSED');

-- CreateEnum
CREATE TYPE "ExpenseClaimStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'PARTNER_REVIEW', 'RETURNED_TO_SPECIALIST');

-- CreateEnum
CREATE TYPE "PayoutMethod" AS ENUM ('BKASH', 'NAGAD', 'BANK');

-- CreateEnum
CREATE TYPE "WithdrawalStatus" AS ENUM ('PENDING', 'PAID', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "mobileNumber" VARCHAR(15) NOT NULL,
    "otp" VARCHAR(8),
    "otpExpire" TIMESTAMP(3),
    "name" VARCHAR(100),
    "username" VARCHAR(30),
    "districtId" INTEGER,
    "upazilaId" INTEGER,
    "email" TEXT,
    "dateOfBirth" DATE,
    "profilePhoto" VARCHAR(255),
    "wrongInfoWarnings" INTEGER NOT NULL DEFAULT 0,
    "role" "UserRole" NOT NULL DEFAULT 'CLIENT',
    "status" "UserStatus" NOT NULL DEFAULT 'INACTIVE',
    "isVerified" BOOLEAN NOT NULL DEFAULT false,
    "isRestricted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserAddress" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "addressText" TEXT NOT NULL,
    "latitude" DECIMAL(10,8),
    "longitude" DECIMAL(11,8),
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UserAddress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "address" TEXT,
    "gender" "Gender",
    "dateOfBirth" DATE,
    "rating" DECIMAL(3,2) NOT NULL DEFAULT 0.0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "kind" "ServiceKind" NOT NULL DEFAULT 'HOME',
    "bio" TEXT,
    "portfolioLinks" TEXT[],
    "cvLink" TEXT,
    "cvFileKey" VARCHAR(120),
    "rating" DECIMAL(3,2) NOT NULL DEFAULT 0.0,
    "companyName" VARCHAR(120),
    "totalCompletedOrders" INTEGER NOT NULL DEFAULT 0,
    "level" "PartnerLevel" NOT NULL DEFAULT 'LEVEL_0',
    "isLevelLocked" BOOLEAN NOT NULL DEFAULT false,
    "levelLockReason" VARCHAR(300),
    "experienceYears" INTEGER NOT NULL DEFAULT 0,
    "ownOrderChargeRate" DECIMAL(5,2),
    "kycGraceUntil" TIMESTAMP(3),
    "isAvailable" BOOLEAN NOT NULL DEFAULT true,
    "monthlyEarnings" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "walletBalance" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "commissionRate" DECIMAL(5,2),
    "isBlockedForNegative" BOOLEAN NOT NULL DEFAULT false,
    "autoApproveRequests" BOOLEAN NOT NULL DEFAULT false,
    "isCompanyEmployee" BOOLEAN NOT NULL DEFAULT false,
    "isAutoVerified" BOOLEAN NOT NULL DEFAULT false,
    "partnerStatus" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CounselorProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "activeChatCount" INTEGER NOT NULL DEFAULT 0,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "maxConcurrentLimit" INTEGER NOT NULL DEFAULT 0,
    "avgResponseTimeSec" INTEGER NOT NULL DEFAULT 0,
    "isPaused" BOOLEAN NOT NULL DEFAULT false,
    "monthlyTarget" DECIMAL(12,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CounselorProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SpecialistProfile" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "partnerAgencyId" TEXT,
    "lastLoginAt" TIMESTAMP(3),
    "invitedAt" TIMESTAMP(3),
    "currentLat" DECIMAL(10,8),
    "currentLong" DECIMAL(11,8),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SpecialistProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerKyc" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "fullName" VARCHAR(100),
    "fatherName" VARCHAR(100),
    "motherName" VARCHAR(100),
    "gender" VARCHAR(10),
    "contactPhone" VARCHAR(20),
    "districtId" INTEGER,
    "upazilaId" INTEGER,
    "postCode" VARCHAR(4),
    "addressDetail" VARCHAR(300),
    "nidNumber" VARCHAR(30),
    "tradeLicenseNo" VARCHAR(40),
    "status" "KycStatus" NOT NULL DEFAULT 'PENDING',
    "nidFrontUrl" VARCHAR(255),
    "nidBackUrl" VARCHAR(255),
    "selfieUrl" VARCHAR(255),
    "emergencyContacts" JSONB NOT NULL DEFAULT '[]',
    "submittedAt" TIMESTAMP(3),
    "termsAcceptedAt" TIMESTAMP(3),
    "termsVersion" VARCHAR(40),
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "rejectReason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PartnerKyc_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OtpRequest" (
    "id" TEXT NOT NULL,
    "phoneNumber" VARCHAR(20) NOT NULL,
    "codeHash" TEXT,
    "expiresAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMP(3),
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "dailyWindowStart" TIMESTAMP(3) NOT NULL,
    "dailySendCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OtpRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "replacedByTokenId" TEXT,
    "userAgent" TEXT,
    "ipAddress" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceCategory" (
    "id" TEXT NOT NULL,
    "kind" "ServiceKind" NOT NULL DEFAULT 'HOME',
    "groupId" TEXT,
    "imageUrl" VARCHAR(500),
    "included" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excluded" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "details" TEXT,
    "howToOrder" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "name" VARCHAR(100) NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "iconUrl" VARCHAR(255),
    "isFixedPrice" BOOLEAN NOT NULL DEFAULT false,
    "basePrice" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "icon" VARCHAR(16),
    "shortDescription" VARCHAR(160),
    "isPopular" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "ServiceCategory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceGroup" (
    "id" TEXT NOT NULL,
    "kind" "ServiceKind" NOT NULL DEFAULT 'HOME',
    "name" VARCHAR(100) NOT NULL,
    "nameBn" VARCHAR(150),
    "slug" VARCHAR(120) NOT NULL,
    "iconUrl" VARCHAR(500),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceVariant" (
    "id" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "nameBn" VARCHAR(150),
    "imageUrl" VARCHAR(500),
    "price" DECIMAL(10,2) NOT NULL,
    "originalPrice" DECIMAL(10,2),
    "priceUnit" "PriceUnit" NOT NULL DEFAULT 'FIXED',
    "durationMin" INTEGER,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceVariant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceFaq" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT,
    "serviceId" TEXT,
    "question" VARCHAR(300) NOT NULL,
    "questionBn" VARCHAR(400),
    "answer" TEXT NOT NULL,
    "answerBn" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceFaq_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Service" (
    "id" TEXT NOT NULL,
    "isCustom" BOOLEAN NOT NULL DEFAULT false,
    "included" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excluded" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "details" TEXT,
    "categoryId" TEXT NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "nameBn" VARCHAR(150),
    "imageUrl" VARCHAR(500),
    "features" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" VARCHAR(255),
    "isFixedPrice" BOOLEAN NOT NULL DEFAULT false,
    "isPopular" BOOLEAN NOT NULL DEFAULT false,
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "basePrice" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "durationMin" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "slug" VARCHAR(120) NOT NULL,
    "priceUnit" "PriceUnit" NOT NULL DEFAULT 'FIXED',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "Service_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceAssignee" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceAssignee_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatSession" (
    "id" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "counselorId" TEXT,
    "partnerId" TEXT,
    "clientProfileId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "tabCategory" "ChatTabCategory" NOT NULL DEFAULT 'SERVICE',
    "flowType" "ChatFlowType" NOT NULL DEFAULT 'CLIENT_PARTNER',
    "assignedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatParticipant" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatParticipant_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Message" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "text" TEXT,
    "fileUrl" TEXT,
    "type" "MessageType" NOT NULL DEFAULT 'TEXT',
    "isRead" BOOLEAN NOT NULL DEFAULT false,
    "isSend" BOOLEAN NOT NULL DEFAULT false,
    "isDeleted" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "orderId" TEXT,

    CONSTRAINT "Message_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatReadMark" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "orderKey" TEXT NOT NULL DEFAULT '',
    "lastReadAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatReadMark_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ChatAuditLog" (
    "id" BIGSERIAL NOT NULL,
    "sessionId" TEXT NOT NULL,
    "senderId" TEXT,
    "flowType" "AuditFlowType" NOT NULL,
    "messageType" "MessageType",
    "messagePayload" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ActiveChatSlot" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "serviceId" TEXT NOT NULL,
    "status" "ChatSlotStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ActiveChatSlot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientRetention" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "isChatActive" BOOLEAN NOT NULL DEFAULT true,
    "removedReason" VARCHAR(255),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ClientRetention_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL,
    "serviceKind" "ServiceKind" NOT NULL DEFAULT 'HOME',
    "referenceCode" VARCHAR(6) NOT NULL,
    "completedAt" TIMESTAMP(3),
    "reviewsPublishedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "partnerId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "specialistId" TEXT,
    "serviceId" TEXT NOT NULL,
    "categoryId" TEXT,
    "isPricePending" BOOLEAN NOT NULL DEFAULT false,
    "originalPrice" DECIMAL(10,2) NOT NULL,
    "adminCommission" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "commissionRate" DECIMAL(5,2) NOT NULL DEFAULT 10.0,
    "additionalPrice" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "totalPrice" DECIMAL(10,2) NOT NULL,
    "priceEditCount" INTEGER NOT NULL DEFAULT 0,
    "createdByRole" "OrderCreator" NOT NULL DEFAULT 'CLIENT',
    "createdById" TEXT,
    "counselorId" TEXT,
    "advancePaid" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "dueAmount" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "paymentStatus" "PaymentStatus" NOT NULL DEFAULT 'UNPAID',
    "orderStatus" "OrderStatus" NOT NULL DEFAULT 'PENDING',
    "isOnHold" BOOLEAN NOT NULL DEFAULT false,
    "followUpAt" TIMESTAMP(3),
    "followUpByWorker" BOOLEAN NOT NULL DEFAULT false,
    "unservedAt" TIMESTAMP(3),
    "holdReason" VARCHAR(300),
    "heldAt" TIMESTAMP(3),
    "cancelPaidAmount" DECIMAL(10,2),
    "cancelSettledAt" TIMESTAMP(3),
    "legalEscalatedAt" TIMESTAMP(3),
    "isTimed" BOOLEAN NOT NULL DEFAULT true,
    "arrivedAt" TIMESTAMP(3),
    "workMinutes" INTEGER,
    "arrivalShiftMin" INTEGER NOT NULL DEFAULT 0,
    "workShiftMin" INTEGER NOT NULL DEFAULT 0,
    "arrivalDisputedAt" TIMESTAMP(3),
    "arrivalDisputeConfirmed" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Order_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderCounselorLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromCounselorId" TEXT,
    "toCounselorId" TEXT,
    "actorId" TEXT,
    "kind" VARCHAR(12) NOT NULL,
    "reason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderCounselorLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderQuote" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "totalAmount" DECIMAL(10,2) NOT NULL,
    "note" VARCHAR(500),
    "status" "QuoteStatus" NOT NULL DEFAULT 'PENDING',
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderQuote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderPaymentAndTip" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "paymentMode" "PaymentMode" NOT NULL,
    "serviceAmountPaid" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "tipAmount" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "hasTip" BOOLEAN NOT NULL DEFAULT false,
    "confirmationStatus" "ConfirmationStatus" NOT NULL DEFAULT 'PENDING',
    "confirmationDeadline" TIMESTAMP(3),
    "clientConfirmedAt" TIMESTAMP(3),
    "disputeReason" TEXT,
    "varianceFlag" BOOLEAN NOT NULL DEFAULT false,
    "isGuestOrder" BOOLEAN NOT NULL DEFAULT false,
    "completedByPartner" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderPaymentAndTip_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRevision" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "issueDescription" TEXT NOT NULL,
    "attachedImages" TEXT[],
    "revisionStatus" "RevisionStatus" NOT NULL DEFAULT 'REQUESTED',
    "warrantyExpiresAt" TIMESTAMP(3),
    "completionReason" TEXT,
    "wasQualityIssue" BOOLEAN,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceRevision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderStatusLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "changedById" TEXT NOT NULL,
    "changedByRole" "UserRole" NOT NULL,
    "changedByName" VARCHAR(120),
    "fromStatus" "OrderStatus" NOT NULL,
    "toStatus" "OrderStatus" NOT NULL,
    "wasOnHold" BOOLEAN NOT NULL DEFAULT false,
    "isOnHold" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(500) NOT NULL,
    "approvedByName" VARCHAR(120),
    "clientPaid" BOOLEAN,
    "clientPaidAmount" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderStatusLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderTimeExtension" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "kind" "TimeExtensionKind" NOT NULL,
    "minutes" INTEGER NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "status" "TimeExtensionStatus" NOT NULL DEFAULT 'PENDING',
    "requestedById" TEXT NOT NULL,
    "requestedByName" VARCHAR(120),
    "respondedById" TEXT,
    "respondedAt" TIMESTAMP(3),
    "autoAcceptAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderTimeExtension_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderStatusRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByRole" "UserRole" NOT NULL,
    "requestedByName" VARCHAR(120),
    "toStatus" "OrderStatus",
    "onHold" BOOLEAN NOT NULL DEFAULT false,
    "reason" VARCHAR(500) NOT NULL,
    "clientPaid" BOOLEAN,
    "clientPaidAmount" DECIMAL(10,2),
    "expenseItems" JSONB,
    "billAmount" DECIMAL(10,2),
    "tipAmount" DECIMAL(10,2),
    "followUpAt" TIMESTAMP(3),
    "flaggedWrongInfo" BOOLEAN NOT NULL DEFAULT false,
    "state" "OrderStatusRequestState" NOT NULL DEFAULT 'PENDING',
    "decidedById" TEXT,
    "decidedByName" VARCHAR(120),
    "decisionNote" VARCHAR(500),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderStatusRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderScheduleChange" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "requestedByRole" "UserRole" NOT NULL,
    "requestedByName" VARCHAR(120),
    "fromDate" DATE NOT NULL,
    "fromSlot" VARCHAR(40) NOT NULL,
    "toDate" DATE NOT NULL,
    "toSlot" VARCHAR(40) NOT NULL,
    "reason" VARCHAR(300),
    "approverSide" VARCHAR(20),
    "state" "OrderStatusRequestState" NOT NULL DEFAULT 'PENDING',
    "autoApproveAt" TIMESTAMP(3),
    "isAutoApproved" BOOLEAN NOT NULL DEFAULT false,
    "decidedById" TEXT,
    "decidedByName" VARCHAR(120),
    "decisionNote" VARCHAR(300),
    "decidedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderScheduleChange_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerReview" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientRating" INTEGER NOT NULL,
    "partnerRating" INTEGER,
    "reviewComment" TEXT,
    "continueWithPartner" BOOLEAN NOT NULL DEFAULT false,
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "moderationStatus" "ModerationStatus" NOT NULL DEFAULT 'PENDING',
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "PartnerReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CounselorAuditLog" (
    "id" TEXT NOT NULL,
    "counselorId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "actionType" "CounselorActionType" NOT NULL,
    "remarks" VARCHAR(255),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CounselorAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceQuestion" (
    "id" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "text" VARCHAR(255) NOT NULL,
    "textBn" VARCHAR(300),
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ServiceQuestion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceQuestionOption" (
    "id" TEXT NOT NULL,
    "questionId" TEXT NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "labelBn" VARCHAR(150),
    "unitPrice" DECIMAL(10,2) NOT NULL DEFAULT 0.0,
    "isCountable" BOOLEAN NOT NULL DEFAULT false,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ServiceQuestionOption_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderBookingDetail" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "subServiceId" TEXT,
    "subServiceName" VARCHAR(200) NOT NULL,
    "customServiceName" VARCHAR(100),
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "description" TEXT,
    "districtId" INTEGER NOT NULL,
    "upazilaId" INTEGER NOT NULL,
    "addressDetail" VARCHAR(300) NOT NULL,
    "scheduledDate" DATE NOT NULL,
    "timeSlot" VARCHAR(40) NOT NULL,
    "imageUrls" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "priceBreakdown" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderBookingDetail_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "subServiceId" TEXT NOT NULL,
    "nameSnapshot" VARCHAR(100) NOT NULL,
    "unitPriceSnapshot" DECIMAL(10,2) NOT NULL,
    "priceUnitSnapshot" "PriceUnit" NOT NULL DEFAULT 'FIXED',
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "lineTotal" DECIMAL(10,2) NOT NULL,
    "durationSnapshot" INTEGER,
    "variantId" TEXT,
    "variantNameSnapshot" VARCHAR(100),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExtraChargeRequest" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "totalAmount" DECIMAL(10,2) NOT NULL,
    "previousTotal" DECIMAL(10,2) NOT NULL,
    "status" "ExtraChargeStatus" NOT NULL DEFAULT 'PENDING',
    "respondedAt" TIMESTAMP(3),
    "autoApproveAt" TIMESTAMP(3),
    "isAutoApproved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExtraChargeRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientRating" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "ratedById" TEXT NOT NULL,
    "rating" INTEGER NOT NULL,
    "comment" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedAt" TIMESTAMP(3),

    CONSTRAINT "ClientRating_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderDelivery" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "link" VARCHAR(500) NOT NULL,
    "note" VARCHAR(500),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderAdvancePayment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "method" "PaymentMode" NOT NULL,
    "transactionId" TEXT NOT NULL,
    "totalAtPayment" DECIMAL(10,2),
    "dueAfter" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderAdvancePayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderOffer" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "wave" INTEGER NOT NULL,
    "status" "OfferStatus" NOT NULL DEFAULT 'OFFERED',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "respondedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderOffer_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportThread" (
    "id" TEXT NOT NULL,
    "memberId" TEXT NOT NULL,
    "lastStaffReadAt" TIMESTAMP(3),
    "lastMemberReadAt" TIMESTAMP(3),
    "handlerId" TEXT,
    "handlerSeenAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SupportThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SupportMessage" (
    "id" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "type" VARCHAR(10) NOT NULL DEFAULT 'TEXT',
    "fileUrl" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SupportMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerServiceArea" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "districtId" INTEGER NOT NULL,
    "upazilaId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerServiceArea_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserModerationLog" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" VARCHAR(20) NOT NULL,
    "reason" VARCHAR(300),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserModerationLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderReassignment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "fromPartnerId" TEXT NOT NULL,
    "fromSpecialistId" TEXT,
    "toPartnerId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "reason" VARCHAR(300) NOT NULL,
    "state" "OrderReassignmentState" NOT NULL DEFAULT 'OFFERED',
    "arrivalLateMin" INTEGER,
    "noShowConfirmed" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "doneAt" TIMESTAMP(3),

    CONSTRAINT "OrderReassignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderAssignmentLog" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderAssignmentLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OrderExpenseClaim" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "submittedById" TEXT NOT NULL,
    "items" JSONB NOT NULL,
    "claimedTotal" DECIMAL(10,2) NOT NULL,
    "isFromSpecialist" BOOLEAN NOT NULL DEFAULT false,
    "history" JSONB NOT NULL DEFAULT '[]',
    "partnerNote" VARCHAR(300),
    "approvedItems" JSONB,
    "approvedTotal" DECIMAL(10,2),
    "status" "ExpenseClaimStatus" NOT NULL DEFAULT 'PENDING',
    "reviewNote" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "commissionBefore" DECIMAL(10,2),
    "commissionAfter" DECIMAL(10,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderExpenseClaim_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WalletCredit" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "availableAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletCredit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WithdrawalRequest" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "method" "PayoutMethod" NOT NULL,
    "accountNumber" VARCHAR(40) NOT NULL,
    "accountName" VARCHAR(100) NOT NULL,
    "bankName" VARCHAR(100),
    "branchName" VARCHAR(100),
    "status" "WithdrawalStatus" NOT NULL DEFAULT 'PENDING',
    "transactionRef" VARCHAR(100),
    "reviewNote" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WithdrawalRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DueReminder" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "message" TEXT NOT NULL,
    "sentById" TEXT,
    "isAutomatic" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DueReminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LevelSetting" (
    "level" "PartnerLevel" NOT NULL,
    "successScore" DECIMAL(3,1) NOT NULL,
    "rating" DECIMAL(3,2) NOT NULL,
    "responseRate" INTEGER NOT NULL,
    "orders" INTEGER NOT NULL,
    "uniqueClients" INTEGER NOT NULL,
    "earnings" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "LevelSetting_pkey" PRIMARY KEY ("level")
);

-- CreateTable
CREATE TABLE "CompanyProfile" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "name" TEXT,
    "tagline" TEXT,
    "bio" TEXT,
    "logoUrl" TEXT,
    "showcase" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "CompanyProfile_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyReview" (
    "id" TEXT NOT NULL,
    "reviewerName" TEXT NOT NULL,
    "reviewerPhotoUrl" TEXT,
    "rating" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdById" TEXT,

    CONSTRAINT "CompanyReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PlatformSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "partnerOrderChargeEnabled" BOOLEAN NOT NULL DEFAULT true,
    "partnerOrderChargeRate" DECIMAL(5,2) NOT NULL DEFAULT 10.0,
    "platformOrderCommissionRate" DECIMAL(5,2) NOT NULL DEFAULT 50.0,
    "counselorPermissions" JSONB NOT NULL DEFAULT '{}',
    "bkashNumber" VARCHAR(20) NOT NULL DEFAULT '01844909222',
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DispatchSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "isEnabled" BOOLEAN NOT NULL DEFAULT false,
    "responseRate" INTEGER NOT NULL DEFAULT 8,
    "responseSpeed" INTEGER NOT NULL DEFAULT 5,
    "successScore" INTEGER NOT NULL DEFAULT 8,
    "rating" INTEGER NOT NULL DEFAULT 6,
    "behaviour" INTEGER NOT NULL DEFAULT 7,
    "level" INTEGER NOT NULL DEFAULT 4,
    "experience" INTEGER NOT NULL DEFAULT 3,
    "workload" INTEGER NOT NULL DEFAULT 5,
    "newcomer" INTEGER NOT NULL DEFAULT 3,
    "punctuality" INTEGER NOT NULL DEFAULT 7,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "DispatchSetting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PartnerDispatchStats" (
    "partnerId" TEXT NOT NULL,
    "responseRate" INTEGER,
    "avgResponseSeconds" INTEGER,
    "successScore" DECIMAL(3,1),
    "rating" DECIMAL(3,2),
    "behaviour" INTEGER NOT NULL DEFAULT 100,
    "level" "PartnerLevel" NOT NULL DEFAULT 'LEVEL_0',
    "completedOrders" INTEGER NOT NULL DEFAULT 0,
    "activeOrders" INTEGER NOT NULL DEFAULT 0,
    "punctuality" INTEGER,
    "refreshedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerDispatchStats_pkey" PRIMARY KEY ("partnerId")
);

-- CreateTable
CREATE TABLE "PartnerTermsVersion" (
    "version" INTEGER NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "sections" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,

    CONSTRAINT "PartnerTermsVersion_pkey" PRIMARY KEY ("version")
);

-- CreateTable
CREATE TABLE "PartnerTermsAcceptance" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "acceptedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PartnerTermsAcceptance_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnservedOrderRequest" (
    "id" TEXT NOT NULL,
    "clientUserId" TEXT NOT NULL,
    "categoryId" TEXT,
    "serviceId" TEXT,
    "serviceName" TEXT NOT NULL,
    "districtId" INTEGER NOT NULL,
    "upazilaId" INTEGER NOT NULL,
    "addressDetail" TEXT,
    "scheduledDate" TIMESTAMP(3),
    "timeSlot" TEXT,
    "description" TEXT,
    "lines" JSONB NOT NULL DEFAULT '[]',
    "totalAmount" DECIMAL(10,2),
    "createdByRole" TEXT NOT NULL,
    "createdById" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "adminNote" TEXT,
    "handledById" TEXT,
    "handledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnservedOrderRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Broadcast" (
    "id" TEXT NOT NULL,
    "createdById" TEXT NOT NULL,
    "channel" VARCHAR(20) NOT NULL DEFAULT 'MESSAGE',
    "title" VARCHAR(160),
    "message" TEXT NOT NULL,
    "audienceRole" VARCHAR(20) NOT NULL,
    "verification" VARCHAR(20) NOT NULL DEFAULT 'ALL',
    "pickMode" VARCHAR(20) NOT NULL DEFAULT 'ALL',
    "topN" INTEGER,
    "includeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "excludeIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "viaApp" BOOLEAN NOT NULL DEFAULT true,
    "viaSms" BOOLEAN NOT NULL DEFAULT false,
    "scheduledAt" TIMESTAMP(3) NOT NULL,
    "status" VARCHAR(20) NOT NULL DEFAULT 'SCHEDULED',
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "appSent" INTEGER NOT NULL DEFAULT 0,
    "smsStatus" VARCHAR(20) NOT NULL DEFAULT 'NONE',
    "error" TEXT,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Broadcast_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WelcomeBanner" (
    "id" TEXT NOT NULL,
    "kind" VARCHAR(10) NOT NULL,
    "url" VARCHAR(255) NOT NULL,
    "coverUrl" VARCHAR(255),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WelcomeBanner_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmsLog" (
    "id" TEXT NOT NULL,
    "purpose" VARCHAR(30) NOT NULL,
    "toNumber" VARCHAR(20) NOT NULL,
    "text" TEXT NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "account" VARCHAR(1),
    "isFallback" BOOLEAN NOT NULL DEFAULT false,
    "segments" INTEGER NOT NULL DEFAULT 1,
    "isUnicode" BOOLEAN NOT NULL DEFAULT false,
    "gatewayStatus" INTEGER,
    "gatewayMessageId" VARCHAR(50),
    "reason" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SmsLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SitePage" (
    "key" VARCHAR(40) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "intro" TEXT NOT NULL DEFAULT '',
    "sections" JSONB NOT NULL DEFAULT '[]',
    "contact" JSONB,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "updatedById" TEXT,

    CONSTRAINT "SitePage_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "OrderFollowUpMiss" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "followUpAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OrderFollowUpMiss_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DueCashPayment" (
    "id" TEXT NOT NULL,
    "partnerId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "receiverId" TEXT,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "method" VARCHAR(8) NOT NULL DEFAULT 'CASH',
    "reviewNote" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DueCashPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ManualPayment" (
    "id" TEXT NOT NULL,
    "purpose" VARCHAR(24) NOT NULL,
    "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
    "payerId" TEXT NOT NULL,
    "orderId" TEXT,
    "amount" DECIMAL(10,2) NOT NULL,
    "tipAmount" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "senderNumber" VARCHAR(20) NOT NULL,
    "transactionId" VARCHAR(40) NOT NULL,
    "screenshotUrl" TEXT NOT NULL,
    "note" VARCHAR(300),
    "reviewNote" VARCHAR(300),
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ManualPayment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" VARCHAR(30) NOT NULL DEFAULT 'INFO',
    "title" VARCHAR(160) NOT NULL,
    "body" TEXT,
    "orderId" TEXT,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_mobileNumber_key" ON "User"("mobileNumber");

-- CreateIndex
CREATE UNIQUE INDEX "User_username_key" ON "User"("username");

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "User_mobileNumber_name_idx" ON "User"("mobileNumber", "name");

-- CreateIndex
CREATE INDEX "UserAddress_userId_idx" ON "UserAddress"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientProfile_userId_key" ON "ClientProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerProfile_userId_key" ON "PartnerProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "CounselorProfile_userId_key" ON "CounselorProfile"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "SpecialistProfile_userId_key" ON "SpecialistProfile"("userId");

-- CreateIndex
CREATE INDEX "SpecialistProfile_partnerAgencyId_idx" ON "SpecialistProfile"("partnerAgencyId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerKyc_partnerId_key" ON "PartnerKyc"("partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "OtpRequest_phoneNumber_key" ON "OtpRequest"("phoneNumber");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshToken_tokenHash_key" ON "RefreshToken"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshToken_userId_idx" ON "RefreshToken"("userId");

-- CreateIndex
CREATE INDEX "RefreshToken_familyId_idx" ON "RefreshToken"("familyId");

-- CreateIndex
CREATE INDEX "RefreshToken_expiresAt_idx" ON "RefreshToken"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_name_key" ON "ServiceCategory"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceCategory_slug_key" ON "ServiceCategory"("slug");

-- CreateIndex
CREATE INDEX "ServiceCategory_sortOrder_idx" ON "ServiceCategory"("sortOrder");

-- CreateIndex
CREATE INDEX "ServiceCategory_groupId_idx" ON "ServiceCategory"("groupId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceGroup_name_key" ON "ServiceGroup"("name");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceGroup_slug_key" ON "ServiceGroup"("slug");

-- CreateIndex
CREATE INDEX "ServiceGroup_sortOrder_idx" ON "ServiceGroup"("sortOrder");

-- CreateIndex
CREATE INDEX "ServiceVariant_serviceId_idx" ON "ServiceVariant"("serviceId");

-- CreateIndex
CREATE INDEX "ServiceFaq_categoryId_idx" ON "ServiceFaq"("categoryId");

-- CreateIndex
CREATE INDEX "ServiceFaq_serviceId_idx" ON "ServiceFaq"("serviceId");

-- CreateIndex
CREATE INDEX "Service_categoryId_idx" ON "Service"("categoryId");

-- CreateIndex
CREATE INDEX "Service_isPopular_idx" ON "Service"("isPopular");

-- CreateIndex
CREATE UNIQUE INDEX "Service_categoryId_slug_key" ON "Service"("categoryId", "slug");

-- CreateIndex
CREATE INDEX "ServiceAssignee_userId_idx" ON "ServiceAssignee"("userId");

-- CreateIndex
CREATE INDEX "ServiceAssignee_serviceId_idx" ON "ServiceAssignee"("serviceId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceAssignee_userId_serviceId_key" ON "ServiceAssignee"("userId", "serviceId");

-- CreateIndex
CREATE INDEX "ChatSession_categoryId_idx" ON "ChatSession"("categoryId");

-- CreateIndex
CREATE INDEX "ChatSession_clientId_idx" ON "ChatSession"("clientId");

-- CreateIndex
CREATE INDEX "ChatSession_counselorId_idx" ON "ChatSession"("counselorId");

-- CreateIndex
CREATE INDEX "ChatSession_partnerId_idx" ON "ChatSession"("partnerId");

-- CreateIndex
CREATE INDEX "ChatSession_clientProfileId_idx" ON "ChatSession"("clientProfileId");

-- CreateIndex
CREATE INDEX "ChatSession_serviceId_idx" ON "ChatSession"("serviceId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatSession_clientProfileId_categoryId_key" ON "ChatSession"("clientProfileId", "categoryId");

-- CreateIndex
CREATE INDEX "ChatParticipant_sessionId_idx" ON "ChatParticipant"("sessionId");

-- CreateIndex
CREATE INDEX "ChatParticipant_userId_idx" ON "ChatParticipant"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatParticipant_sessionId_userId_key" ON "ChatParticipant"("sessionId", "userId");

-- CreateIndex
CREATE INDEX "Message_sessionId_idx" ON "Message"("sessionId");

-- CreateIndex
CREATE INDEX "Message_senderId_idx" ON "Message"("senderId");

-- CreateIndex
CREATE INDEX "Message_orderId_idx" ON "Message"("orderId");

-- CreateIndex
CREATE INDEX "ChatReadMark_sessionId_idx" ON "ChatReadMark"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "ChatReadMark_userId_sessionId_orderKey_key" ON "ChatReadMark"("userId", "sessionId", "orderKey");

-- CreateIndex
CREATE INDEX "ChatAuditLog_sessionId_idx" ON "ChatAuditLog"("sessionId");

-- CreateIndex
CREATE INDEX "ChatAuditLog_senderId_idx" ON "ChatAuditLog"("senderId");

-- CreateIndex
CREATE INDEX "ActiveChatSlot_partnerId_idx" ON "ActiveChatSlot"("partnerId");

-- CreateIndex
CREATE INDEX "ActiveChatSlot_clientId_idx" ON "ActiveChatSlot"("clientId");

-- CreateIndex
CREATE INDEX "ActiveChatSlot_serviceId_idx" ON "ActiveChatSlot"("serviceId");

-- CreateIndex
CREATE INDEX "ClientRetention_partnerId_idx" ON "ClientRetention"("partnerId");

-- CreateIndex
CREATE INDEX "ClientRetention_clientId_idx" ON "ClientRetention"("clientId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientRetention_partnerId_clientId_key" ON "ClientRetention"("partnerId", "clientId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_referenceCode_key" ON "Order"("referenceCode");

-- CreateIndex
CREATE INDEX "Order_partnerId_idx" ON "Order"("partnerId");

-- CreateIndex
CREATE INDEX "Order_clientId_idx" ON "Order"("clientId");

-- CreateIndex
CREATE INDEX "Order_specialistId_idx" ON "Order"("specialistId");

-- CreateIndex
CREATE INDEX "Order_serviceId_idx" ON "Order"("serviceId");

-- CreateIndex
CREATE INDEX "Order_categoryId_idx" ON "Order"("categoryId");

-- CreateIndex
CREATE INDEX "Order_createdById_idx" ON "Order"("createdById");

-- CreateIndex
CREATE INDEX "Order_counselorId_idx" ON "Order"("counselorId");

-- CreateIndex
CREATE INDEX "Order_followUpAt_idx" ON "Order"("followUpAt");

-- CreateIndex
CREATE INDEX "Order_unservedAt_idx" ON "Order"("unservedAt");

-- CreateIndex
CREATE INDEX "Order_orderStatus_isOnHold_idx" ON "Order"("orderStatus", "isOnHold");

-- CreateIndex
CREATE INDEX "OrderCounselorLog_orderId_idx" ON "OrderCounselorLog"("orderId");

-- CreateIndex
CREATE INDEX "OrderCounselorLog_toCounselorId_createdAt_idx" ON "OrderCounselorLog"("toCounselorId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderQuote_orderId_status_idx" ON "OrderQuote"("orderId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "OrderPaymentAndTip_orderId_key" ON "OrderPaymentAndTip"("orderId");

-- CreateIndex
CREATE INDEX "ServiceRevision_orderId_idx" ON "ServiceRevision"("orderId");

-- CreateIndex
CREATE INDEX "OrderStatusLog_orderId_createdAt_idx" ON "OrderStatusLog"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderTimeExtension_orderId_idx" ON "OrderTimeExtension"("orderId");

-- CreateIndex
CREATE INDEX "OrderTimeExtension_status_autoAcceptAt_idx" ON "OrderTimeExtension"("status", "autoAcceptAt");

-- CreateIndex
CREATE INDEX "OrderStatusRequest_orderId_state_idx" ON "OrderStatusRequest"("orderId", "state");

-- CreateIndex
CREATE INDEX "OrderStatusRequest_state_createdAt_idx" ON "OrderStatusRequest"("state", "createdAt");

-- CreateIndex
CREATE INDEX "OrderScheduleChange_orderId_createdAt_idx" ON "OrderScheduleChange"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderScheduleChange_state_autoApproveAt_idx" ON "OrderScheduleChange"("state", "autoApproveAt");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerReview_orderId_key" ON "PartnerReview"("orderId");

-- CreateIndex
CREATE INDEX "PartnerReview_partnerId_idx" ON "PartnerReview"("partnerId");

-- CreateIndex
CREATE INDEX "PartnerReview_clientId_idx" ON "PartnerReview"("clientId");

-- CreateIndex
CREATE INDEX "CounselorAuditLog_counselorId_idx" ON "CounselorAuditLog"("counselorId");

-- CreateIndex
CREATE INDEX "CounselorAuditLog_sessionId_idx" ON "CounselorAuditLog"("sessionId");

-- CreateIndex
CREATE INDEX "ServiceQuestion_categoryId_idx" ON "ServiceQuestion"("categoryId");

-- CreateIndex
CREATE INDEX "ServiceQuestionOption_questionId_idx" ON "ServiceQuestionOption"("questionId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderBookingDetail_orderId_key" ON "OrderBookingDetail"("orderId");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE INDEX "OrderItem_subServiceId_idx" ON "OrderItem"("subServiceId");

-- CreateIndex
CREATE INDEX "OrderItem_variantId_idx" ON "OrderItem"("variantId");

-- CreateIndex
CREATE INDEX "ExtraChargeRequest_orderId_idx" ON "ExtraChargeRequest"("orderId");

-- CreateIndex
CREATE INDEX "ExtraChargeRequest_status_autoApproveAt_idx" ON "ExtraChargeRequest"("status", "autoApproveAt");

-- CreateIndex
CREATE UNIQUE INDEX "ClientRating_orderId_key" ON "ClientRating"("orderId");

-- CreateIndex
CREATE INDEX "ClientRating_clientId_idx" ON "ClientRating"("clientId");

-- CreateIndex
CREATE INDEX "OrderDelivery_orderId_idx" ON "OrderDelivery"("orderId");

-- CreateIndex
CREATE INDEX "OrderAdvancePayment_orderId_idx" ON "OrderAdvancePayment"("orderId");

-- CreateIndex
CREATE INDEX "OrderOffer_orderId_status_idx" ON "OrderOffer"("orderId", "status");

-- CreateIndex
CREATE INDEX "OrderOffer_partnerId_status_idx" ON "OrderOffer"("partnerId", "status");

-- CreateIndex
CREATE INDEX "OrderOffer_status_expiresAt_idx" ON "OrderOffer"("status", "expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderOffer_orderId_partnerId_key" ON "OrderOffer"("orderId", "partnerId");

-- CreateIndex
CREATE UNIQUE INDEX "SupportThread_memberId_key" ON "SupportThread"("memberId");

-- CreateIndex
CREATE INDEX "SupportMessage_threadId_createdAt_idx" ON "SupportMessage"("threadId", "createdAt");

-- CreateIndex
CREATE INDEX "SupportMessage_senderId_idx" ON "SupportMessage"("senderId");

-- CreateIndex
CREATE INDEX "PartnerServiceArea_upazilaId_idx" ON "PartnerServiceArea"("upazilaId");

-- CreateIndex
CREATE INDEX "PartnerServiceArea_districtId_idx" ON "PartnerServiceArea"("districtId");

-- CreateIndex
CREATE UNIQUE INDEX "PartnerServiceArea_partnerId_upazilaId_key" ON "PartnerServiceArea"("partnerId", "upazilaId");

-- CreateIndex
CREATE INDEX "UserModerationLog_userId_createdAt_idx" ON "UserModerationLog"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderReassignment_orderId_state_idx" ON "OrderReassignment"("orderId", "state");

-- CreateIndex
CREATE INDEX "OrderReassignment_fromPartnerId_doneAt_idx" ON "OrderReassignment"("fromPartnerId", "doneAt");

-- CreateIndex
CREATE INDEX "OrderAssignmentLog_orderId_createdAt_idx" ON "OrderAssignmentLog"("orderId", "createdAt");

-- CreateIndex
CREATE INDEX "OrderExpenseClaim_orderId_idx" ON "OrderExpenseClaim"("orderId");

-- CreateIndex
CREATE INDEX "OrderExpenseClaim_status_idx" ON "OrderExpenseClaim"("status");

-- CreateIndex
CREATE INDEX "WalletCredit_partnerId_availableAt_idx" ON "WalletCredit"("partnerId", "availableAt");

-- CreateIndex
CREATE INDEX "WalletCredit_orderId_idx" ON "WalletCredit"("orderId");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_partnerId_idx" ON "WithdrawalRequest"("partnerId");

-- CreateIndex
CREATE INDEX "WithdrawalRequest_status_createdAt_idx" ON "WithdrawalRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "DueReminder_partnerId_createdAt_idx" ON "DueReminder"("partnerId", "createdAt");

-- CreateIndex
CREATE INDEX "CompanyReview_reviewedAt_idx" ON "CompanyReview"("reviewedAt");

-- CreateIndex
CREATE INDEX "PartnerTermsAcceptance_partnerId_version_idx" ON "PartnerTermsAcceptance"("partnerId", "version");

-- CreateIndex
CREATE INDEX "UnservedOrderRequest_status_createdAt_idx" ON "UnservedOrderRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "UnservedOrderRequest_districtId_upazilaId_idx" ON "UnservedOrderRequest"("districtId", "upazilaId");

-- CreateIndex
CREATE INDEX "Broadcast_status_scheduledAt_idx" ON "Broadcast"("status", "scheduledAt");

-- CreateIndex
CREATE INDEX "Broadcast_createdAt_idx" ON "Broadcast"("createdAt");

-- CreateIndex
CREATE INDEX "WelcomeBanner_createdAt_idx" ON "WelcomeBanner"("createdAt");

-- CreateIndex
CREATE INDEX "SmsLog_toNumber_createdAt_idx" ON "SmsLog"("toNumber", "createdAt");

-- CreateIndex
CREATE INDEX "SmsLog_purpose_createdAt_idx" ON "SmsLog"("purpose", "createdAt");

-- CreateIndex
CREATE INDEX "SmsLog_status_createdAt_idx" ON "SmsLog"("status", "createdAt");

-- CreateIndex
CREATE INDEX "OrderFollowUpMiss_partnerId_createdAt_idx" ON "OrderFollowUpMiss"("partnerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "OrderFollowUpMiss_orderId_followUpAt_key" ON "OrderFollowUpMiss"("orderId", "followUpAt");

-- CreateIndex
CREATE INDEX "DueCashPayment_partnerId_status_idx" ON "DueCashPayment"("partnerId", "status");

-- CreateIndex
CREATE INDEX "DueCashPayment_orderId_idx" ON "DueCashPayment"("orderId");

-- CreateIndex
CREATE INDEX "DueCashPayment_receiverId_status_idx" ON "DueCashPayment"("receiverId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ManualPayment_transactionId_key" ON "ManualPayment"("transactionId");

-- CreateIndex
CREATE INDEX "ManualPayment_status_createdAt_idx" ON "ManualPayment"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ManualPayment_payerId_status_idx" ON "ManualPayment"("payerId", "status");

-- CreateIndex
CREATE INDEX "ManualPayment_orderId_idx" ON "ManualPayment"("orderId");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");

-- AddForeignKey
ALTER TABLE "UserAddress" ADD CONSTRAINT "UserAddress_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientProfile" ADD CONSTRAINT "ClientProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerProfile" ADD CONSTRAINT "PartnerProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CounselorProfile" ADD CONSTRAINT "CounselorProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecialistProfile" ADD CONSTRAINT "SpecialistProfile_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SpecialistProfile" ADD CONSTRAINT "SpecialistProfile_partnerAgencyId_fkey" FOREIGN KEY ("partnerAgencyId") REFERENCES "PartnerProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerKyc" ADD CONSTRAINT "PartnerKyc_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshToken" ADD CONSTRAINT "RefreshToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceCategory" ADD CONSTRAINT "ServiceCategory_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "ServiceGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceVariant" ADD CONSTRAINT "ServiceVariant_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceFaq" ADD CONSTRAINT "ServiceFaq_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceFaq" ADD CONSTRAINT "ServiceFaq_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Service" ADD CONSTRAINT "Service_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceAssignee" ADD CONSTRAINT "ServiceAssignee_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceAssignee" ADD CONSTRAINT "ServiceAssignee_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_counselorId_fkey" FOREIGN KEY ("counselorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_clientProfileId_fkey" FOREIGN KEY ("clientProfileId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatSession" ADD CONSTRAINT "ChatSession_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatParticipant" ADD CONSTRAINT "ChatParticipant_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Message" ADD CONSTRAINT "Message_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReadMark" ADD CONSTRAINT "ChatReadMark_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatReadMark" ADD CONSTRAINT "ChatReadMark_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatAuditLog" ADD CONSTRAINT "ChatAuditLog_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatAuditLog" ADD CONSTRAINT "ChatAuditLog_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActiveChatSlot" ADD CONSTRAINT "ActiveChatSlot_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActiveChatSlot" ADD CONSTRAINT "ActiveChatSlot_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ActiveChatSlot" ADD CONSTRAINT "ActiveChatSlot_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientRetention" ADD CONSTRAINT "ClientRetention_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientRetention" ADD CONSTRAINT "ClientRetention_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_specialistId_fkey" FOREIGN KEY ("specialistId") REFERENCES "SpecialistProfile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_counselorId_fkey" FOREIGN KEY ("counselorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_serviceId_fkey" FOREIGN KEY ("serviceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderCounselorLog" ADD CONSTRAINT "OrderCounselorLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderQuote" ADD CONSTRAINT "OrderQuote_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderQuote" ADD CONSTRAINT "OrderQuote_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderPaymentAndTip" ADD CONSTRAINT "OrderPaymentAndTip_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRevision" ADD CONSTRAINT "ServiceRevision_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderStatusLog" ADD CONSTRAINT "OrderStatusLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderTimeExtension" ADD CONSTRAINT "OrderTimeExtension_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderStatusRequest" ADD CONSTRAINT "OrderStatusRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderScheduleChange" ADD CONSTRAINT "OrderScheduleChange_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerReview" ADD CONSTRAINT "PartnerReview_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerReview" ADD CONSTRAINT "PartnerReview_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerReview" ADD CONSTRAINT "PartnerReview_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CounselorAuditLog" ADD CONSTRAINT "CounselorAuditLog_counselorId_fkey" FOREIGN KEY ("counselorId") REFERENCES "CounselorProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CounselorAuditLog" ADD CONSTRAINT "CounselorAuditLog_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "ChatSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceQuestion" ADD CONSTRAINT "ServiceQuestion_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "ServiceCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceQuestionOption" ADD CONSTRAINT "ServiceQuestionOption_questionId_fkey" FOREIGN KEY ("questionId") REFERENCES "ServiceQuestion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderBookingDetail" ADD CONSTRAINT "OrderBookingDetail_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_subServiceId_fkey" FOREIGN KEY ("subServiceId") REFERENCES "Service"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderItem" ADD CONSTRAINT "OrderItem_variantId_fkey" FOREIGN KEY ("variantId") REFERENCES "ServiceVariant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtraChargeRequest" ADD CONSTRAINT "ExtraChargeRequest_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExtraChargeRequest" ADD CONSTRAINT "ExtraChargeRequest_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientRating" ADD CONSTRAINT "ClientRating_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientRating" ADD CONSTRAINT "ClientRating_clientId_fkey" FOREIGN KEY ("clientId") REFERENCES "ClientProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderDelivery" ADD CONSTRAINT "OrderDelivery_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAdvancePayment" ADD CONSTRAINT "OrderAdvancePayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderOffer" ADD CONSTRAINT "OrderOffer_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderOffer" ADD CONSTRAINT "OrderOffer_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportThread" ADD CONSTRAINT "SupportThread_memberId_fkey" FOREIGN KEY ("memberId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_threadId_fkey" FOREIGN KEY ("threadId") REFERENCES "SupportThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SupportMessage" ADD CONSTRAINT "SupportMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerServiceArea" ADD CONSTRAINT "PartnerServiceArea_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserModerationLog" ADD CONSTRAINT "UserModerationLog_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserModerationLog" ADD CONSTRAINT "UserModerationLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderReassignment" ADD CONSTRAINT "OrderReassignment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAssignmentLog" ADD CONSTRAINT "OrderAssignmentLog_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAssignmentLog" ADD CONSTRAINT "OrderAssignmentLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderAssignmentLog" ADD CONSTRAINT "OrderAssignmentLog_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderExpenseClaim" ADD CONSTRAINT "OrderExpenseClaim_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderExpenseClaim" ADD CONSTRAINT "OrderExpenseClaim_submittedById_fkey" FOREIGN KEY ("submittedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderExpenseClaim" ADD CONSTRAINT "OrderExpenseClaim_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletCredit" ADD CONSTRAINT "WalletCredit_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WalletCredit" ADD CONSTRAINT "WalletCredit_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WithdrawalRequest" ADD CONSTRAINT "WithdrawalRequest_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DueReminder" ADD CONSTRAINT "DueReminder_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerDispatchStats" ADD CONSTRAINT "PartnerDispatchStats_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PartnerTermsAcceptance" ADD CONSTRAINT "PartnerTermsAcceptance_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Broadcast" ADD CONSTRAINT "Broadcast_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderFollowUpMiss" ADD CONSTRAINT "OrderFollowUpMiss_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DueCashPayment" ADD CONSTRAINT "DueCashPayment_partnerId_fkey" FOREIGN KEY ("partnerId") REFERENCES "PartnerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DueCashPayment" ADD CONSTRAINT "DueCashPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualPayment" ADD CONSTRAINT "ManualPayment_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ManualPayment" ADD CONSTRAINT "ManualPayment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

