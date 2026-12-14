import { prisma, disconnectDatabase } from "../src/config/database.js";
import {
  UserRole,
  ParentOrderStatus,
  SubOrderStatus,
  PaymentVerificationStatus,
  PaymentMethod,
  TransactionType,
  RefundRequestStatus,
} from "../src/generated/prisma/enums.js";
import { Prisma } from "../src/generated/prisma/client.js";
import { hashPassword } from "../src/utils/password.js";
import {
  refundService,
  RefundTestFaultInjector,
} from "../src/modules/refund/refund.service.js";
import { calculatePaymentFinancials } from "../src/modules/payment/payment.service.js";

const TEST_IDENTIFIERS = {
  customerEmail: "p4s42.customer@foodbare.test",
  customerPhone: "+9779879999991",
  adminEmail: "p4s42.admin@foodbare.test",
  adminPhone: "+9779879999992",
  resto1OwnerEmail: "p4s42.owner1@foodbare.test",
  resto1OwnerPhone: "+9779879999993",
  resto1Slug: "p4s42-resto-1",
};

let passedCount = 0;
let failedCount = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    passedCount++;
    console.log(`  ✅ [PASS] ${message}`);
  } else {
    failedCount++;
    console.error(`  ❌ [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function cleanupStage442Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.4.2 test entities...");
  try {
    // 1. Audit logs
    await prisma.auditLog.deleteMany({
      where: {
        user: { email: { startsWith: "p4s42." } },
      },
    });

    // 2. PaymentTransactions (Temporarily disable immutability trigger for test fixture cleanup only)
    await prisma.$executeRawUnsafe(`ALTER TABLE "payment_transactions" DISABLE TRIGGER trg_protect_payment_transactions;`);
    await prisma.$executeRaw`
      DELETE FROM payment_transactions
      WHERE target_transaction_id IS NOT NULL;
    `;
    await prisma.$executeRaw`
      DELETE FROM payment_transactions
      WHERE payment_id IN (
        SELECT p.id FROM payments p
        JOIN parent_orders po ON po.id = p.parent_order_id
        JOIN users u ON u.id = po.customer_id
        WHERE u.email LIKE 'p4s42.%'
      ) OR performed_by IN (
        SELECT id FROM users WHERE email LIKE 'p4s42.%'
      );
    `;
    await prisma.$executeRawUnsafe(`ALTER TABLE "payment_transactions" ENABLE TRIGGER trg_protect_payment_transactions;`);

    // 3. RefundRequests
    await prisma.refundRequest.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s42." } },
        },
      },
    });

    // 4. PaymentAdjustments
    await prisma.paymentAdjustment.deleteMany({
      where: {
        payment: {
          parentOrder: {
            customer: { email: { startsWith: "p4s42." } },
          },
        },
      },
    });

    // 5. Payments
    await prisma.payment.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s42." } },
        },
      },
    });

    // 6. OrderItems
    await prisma.orderItem.deleteMany({
      where: {
        subOrder: {
          parentOrder: {
            customer: { email: { startsWith: "p4s42." } },
          },
        },
      },
    });

    // 7. SubOrders
    await prisma.restaurantSubOrder.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s42." } },
        },
      },
    });

    // 8. ParentOrders
    await prisma.parentOrder.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s42." } },
      },
    });

    // 9. CustomerAddresses
    await prisma.customerAddress.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s42." } },
      },
    });

    // 10. MenuItems
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s42-" } },
      },
    });

    // 11. Categories
    await prisma.category.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s42-" } },
      },
    });

    // 12. RefreshTokens
    await prisma.refreshToken.deleteMany({
      where: {
        user: { email: { startsWith: "p4s42." } },
      },
    });

    // 13. Users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4s42." },
      },
    });

    // 14. Restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: { startsWith: "p4s42-" },
      },
    });

    console.log("✅ Stage 4.4.2 Database cleanup completed.");
  } catch (err) {
    console.error("Cleanup error:", err);
  }
}

async function runStage442Tests() {
  console.log("\n=======================================================");
  console.log("  FOODBARE STAGE 4.4.2: REFUND LIFECYCLE & COMPLETION SERVICE");
  console.log("=======================================================\n");

  try {
    await cleanupStage442Data();

    // -----------------------------------------------------------------
    // 0. FIXTURE SETUP
    // -----------------------------------------------------------------
    console.log("=== 0. FIXTURE SETUP ===");
    const pwHash = await hashPassword("ValidPassword123!");

    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash: pwHash,
        role: UserRole.ADMIN,
      },
    });

    const customerUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerEmail,
        phone: TEST_IDENTIFIERS.customerPhone,
        passwordHash: pwHash,
        role: UserRole.CUSTOMER,
      },
    });

    const resto = await prisma.restaurant.create({
      data: {
        name: "Stage 4.4.2 Restaurant",
        slug: TEST_IDENTIFIERS.resto1Slug,
        phone: "+97714999999",
        email: "p4s42-resto1@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel, Kathmandu",
        latitude: 27.7172,
        longitude: 85.3123,
        maxDeliveryRadiusKm: 10.0,
      },
    });

    const address = await prisma.customerAddress.create({
      data: {
        customerId: customerUser.id,
        addressLine: "Thamel, Kathmandu",
        district: "Kathmandu",
        latitude: 27.715,
        longitude: 85.312,
        isDefault: true,
      },
    });

    assert(Boolean(adminUser && customerUser && resto && address), "Fixtures initialized successfully");

    // Helper to create an order fixture with payment and sub-order
    async function createOrderFixture(idempotencyKey: string, totalAmount: number, receiptAmount: number) {
      const parentOrder = await prisma.parentOrder.create({
        data: {
          customerId: customerUser.id,
          idempotencyKey,
          requestFingerprint: `fp-${idempotencyKey}`,
          deliveryAddressSnapshot: {
            address_id: address.id,
            address_line: address.addressLine,
            latitude: address.latitude,
            longitude: address.longitude,
          },
          totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
          parentOrderStatus: ParentOrderStatus.PAYMENT_VERIFIED,
        },
      });

      const subOrder = await prisma.restaurantSubOrder.create({
        data: {
          parentOrderId: parentOrder.id,
          restaurantId: resto.id,
          restaurantNameSnapshot: resto.name,
          subtotalAmount: new Prisma.Decimal((totalAmount - 60).toFixed(2)),
          deliveryCharge: new Prisma.Decimal("60.00"),
          totalAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
          subOrderStatus: SubOrderStatus.CANCELLED,
        },
      });

      const payment = await prisma.payment.create({
        data: {
          parentOrderId: parentOrder.id,
          baseExpectedAmount: new Prisma.Decimal(totalAmount.toFixed(2)),
          verificationStatus: PaymentVerificationStatus.VERIFIED,
          verifiedBy: adminUser.id,
          verifiedAt: new Date(),
        },
      });

      // Insert receipt transaction
      await prisma.paymentTransaction.create({
        data: {
          paymentId: payment.id,
          type: TransactionType.RECEIPT,
          amount: new Prisma.Decimal(receiptAmount.toFixed(2)),
          paymentMethod: PaymentMethod.ESEWA,
          transactionReference: `TXN-REC-${idempotencyKey}`,
          performedBy: adminUser.id,
        },
      });

      return { parentOrder, subOrder, payment };
    }

    // -----------------------------------------------------------------
    // 1. REFUND LIFECYCLE: PENDING -> PROCESSING
    // -----------------------------------------------------------------
    console.log("\n=== 1. PENDING -> PROCESSING TESTS ===");

    const fixture1 = await createOrderFixture("test-p4s42-ord1", 560.0, 560.0);
    const refund1 = await prisma.refundRequest.create({
      data: {
        paymentId: fixture1.payment.id,
        parentOrderId: fixture1.parentOrder.id,
        subOrderId: fixture1.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Customer cancelled after order acceptance",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    // Non-existent refund request throws NotFoundError
    let notFoundCaught = false;
    try {
      await refundService.processRefund(adminUser.id, "00000000-0000-0000-0000-000000000000");
    } catch (err: any) {
      notFoundCaught = err.code === "REFUND_REQUEST_NOT_FOUND" || err.statusCode === 404;
    }
    assert(notFoundCaught, "Non-existent refund request throws NOT_FOUND");

    // Process refund: PENDING -> PROCESSING
    const processed1 = await refundService.processRefund(adminUser.id, refund1.id);
    assert(processed1.status === RefundRequestStatus.PROCESSING, "Refund request transitioned to PROCESSING");
    assert(processed1.processedBy === adminUser.id, "Authenticated admin assigned as processedBy");
    assert(processed1.payment?.pendingRefundCommitments === 560.0, "Pending refund commitment reflects 560.00 NPR");
    assert(processed1.payment?.availableRefundableFunds === 0.0, "Available refundable funds reflects 0.00 NPR (560 - 560)");

    // Attempting to re-process an already PROCESSING request rejected with HTTP 422
    let reprocessCaught = false;
    try {
      await refundService.processRefund(adminUser.id, refund1.id);
    } catch (err: any) {
      reprocessCaught = err.statusCode === 422 && err.code === "INVALID_STATUS_TRANSITION";
    }
    assert(reprocessCaught, "Re-processing an already PROCESSING request rejected with HTTP 422");

    // Verify audit log
    const processAudit = await prisma.auditLog.findFirst({
      where: {
        action: "REFUND_PROCESSING_STARTED",
        entityId: refund1.id,
      },
    });
    assert(Boolean(processAudit), "Audit log REFUND_PROCESSING_STARTED recorded atomically");
    assert(processAudit?.userId === adminUser.id, "Audit log correctly attributes admin as actor");

    // -----------------------------------------------------------------
    // 2. REFUND LIFECYCLE: PROCESSING -> COMPLETED
    // -----------------------------------------------------------------
    console.log("\n=== 2. PROCESSING -> COMPLETED TESTS ===");

    // Attempting to complete a PENDING request directly (skipping PROCESSING) rejected
    const fixture2 = await createOrderFixture("test-p4s42-ord2", 560.0, 560.0);
    const refund2Pending = await prisma.refundRequest.create({
      data: {
        paymentId: fixture2.payment.id,
        parentOrderId: fixture2.parentOrder.id,
        subOrderId: fixture2.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Test skip processing",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    let skipProcessingCaught = false;
    try {
      await refundService.completeRefund(adminUser.id, refund2Pending.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-SKIP-001",
      });
    } catch (err: any) {
      skipProcessingCaught = err.statusCode === 422 && err.code === "INVALID_STATUS_TRANSITION";
    }
    assert(skipProcessingCaught, "Completing PENDING request without PROCESSING rejected with HTTP 422");

    // Complete refund 1: PROCESSING -> COMPLETED
    const completed1 = await refundService.completeRefund(adminUser.id, refund1.id, {
      refund_method: PaymentMethod.ESEWA,
      refund_reference: "REF-ORDER1-SUCCESS",
      notes: "Refund disbursed via eSewa merchant dashboard",
    });

    assert(completed1.status === RefundRequestStatus.COMPLETED, "Refund request transitioned to COMPLETED");
    assert(completed1.refundReference === "REF-ORDER1-SUCCESS", "Refund reference recorded on request");
    assert(completed1.transaction !== null && completed1.transaction !== undefined, "Transaction included in detail response");
    assert(completed1.transaction?.type === TransactionType.REFUND, "Transaction type is REFUND");
    assert(completed1.transaction?.amount === 560.0, "Transaction amount matches refund amount (560.00 NPR)");
    assert(completed1.transaction?.transactionReference === "REF-ORDER1-SUCCESS", "Transaction reference matches DTO");
    assert(completed1.payment?.actualNetCashReceived === 0.0, "Actual net cash received dropped to 0.00 NPR");
    assert(completed1.payment?.verificationStatus === PaymentVerificationStatus.REFUNDED, "Payment status became REFUNDED upon full refund");

    // Parent order transitioned to CANCELLED_REFUNDED
    const parentOrder1 = await prisma.parentOrder.findUnique({ where: { id: fixture1.parentOrder.id } });
    assert(parentOrder1?.parentOrderStatus === ParentOrderStatus.CANCELLED_REFUNDED, "Parent order synchronized to CANCELLED_REFUNDED");

    // Verify exactly 1 REFUND transaction in ledger for this refund request
    const refundTransactions = await prisma.paymentTransaction.findMany({
      where: { refundRequestId: refund1.id },
    });
    assert(refundTransactions.length === 1, "Exactly one REFUND payment transaction inserted in ledger");

    // Attempting to complete already completed request rejected with HTTP 422
    let dupCompleteCaught = false;
    try {
      await refundService.completeRefund(adminUser.id, refund1.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-ORDER1-DUP",
      });
    } catch (err: any) {
      dupCompleteCaught = err.statusCode === 422 && err.code === "REFUND_ALREADY_COMPLETED";
    }
    assert(dupCompleteCaught, "Completing an already COMPLETED request rejected with HTTP 422");

    // Duplicate refund transaction reference rejected with HTTP 409
    await refundService.processRefund(adminUser.id, refund2Pending.id);
    let dupRefCaught = false;
    try {
      await refundService.completeRefund(adminUser.id, refund2Pending.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-ORDER1-SUCCESS", // duplicate reference
      });
    } catch (err: any) {
      dupRefCaught = err.statusCode === 409 && err.code === "DUPLICATE_TRANSACTION_REFERENCE";
    }
    assert(dupRefCaught, "Duplicate refund transaction reference rejected with HTTP 409");

    // Complete refund 2 with unique reference
    await refundService.completeRefund(adminUser.id, refund2Pending.id, {
      refund_method: PaymentMethod.ESEWA,
      refund_reference: "REF-ORDER2-SUCCESS",
    });

    // -----------------------------------------------------------------
    // 3. REFUND LIFECYCLE: PROCESSING -> FAILED & RELEASE OF COMMITMENT
    // -----------------------------------------------------------------
    console.log("\n=== 3. PROCESSING -> FAILED TESTS ===");

    const fixture3 = await createOrderFixture("test-p4s42-ord3", 560.0, 560.0);
    const refund3 = await prisma.refundRequest.create({
      data: {
        paymentId: fixture3.payment.id,
        parentOrderId: fixture3.parentOrder.id,
        subOrderId: fixture3.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Customer cancellation",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    await refundService.processRefund(adminUser.id, refund3.id);

    // Fail refund with reason
    const failed3 = await refundService.failRefund(adminUser.id, refund3.id, {
      failure_reason: "Customer bank account details incorrect / account closed",
    });

    assert(failed3.status === RefundRequestStatus.FAILED, "Refund request transitioned to FAILED");
    assert(failed3.failureReason === "Customer bank account details incorrect / account closed", "Failure reason recorded on request");

    // Check that pending commitment is released
    const p3Details = await refundService.getRefundById(refund3.id);
    assert(p3Details.payment?.pendingRefundCommitments === 0.0, "Pending refund commitments released back to 0.00 NPR");
    assert(p3Details.payment?.availableRefundableFunds === 560.0, "Available refundable funds restored to 560.00 NPR");

    // Verify no REFUND transaction was inserted for failed refund
    const failedTxs = await prisma.paymentTransaction.findMany({
      where: { refundRequestId: refund3.id },
    });
    assert(failedTxs.length === 0, "No payment transaction inserted for failed refund");

    // Verify audit log
    const failAudit = await prisma.auditLog.findFirst({
      where: {
        action: "REFUND_FAILED",
        entityId: refund3.id,
      },
    });
    assert(Boolean(failAudit), "Audit log REFUND_FAILED recorded atomically");

    // -----------------------------------------------------------------
    // 4. REFUND LIFECYCLE: FAILED -> PROCESSING (RETRY)
    // -----------------------------------------------------------------
    console.log("\n=== 4. FAILED -> PROCESSING (RETRY) TESTS ===");

    // Attempting to retry a non-FAILED request rejected
    let retryProcessingCaught = false;
    try {
      await refundService.retryRefund(adminUser.id, refund1.id); // COMPLETED
    } catch (err: any) {
      retryProcessingCaught = err.statusCode === 422;
    }
    assert(retryProcessingCaught, "Retrying a COMPLETED request rejected with HTTP 422");

    // Retry failed refund 3
    const retried3 = await refundService.retryRefund(adminUser.id, refund3.id);
    assert(retried3.status === RefundRequestStatus.PROCESSING, "Retried refund transitioned back to PROCESSING");
    assert(retried3.failureReason === null, "Failure reason cleared on retry");

    // Verify commitment re-reserved
    const p3AfterRetry = await refundService.getRefundById(refund3.id);
    assert(p3AfterRetry.payment?.pendingRefundCommitments === 560.0, "Pending commitments re-reserved to 560.00 NPR");
    assert(p3AfterRetry.payment?.availableRefundableFunds === 0.0, "Available refundable funds re-decremented to 0.00 NPR");

    // Verify audit log
    const retryAudit = await prisma.auditLog.findFirst({
      where: {
        action: "REFUND_RETRIED",
        entityId: refund3.id,
      },
    });
    assert(Boolean(retryAudit), "Audit log REFUND_RETRIED recorded atomically");

    // -----------------------------------------------------------------
    // 5. REFUND LIFECYCLE: FAILED -> CANCELLED (ARCHIVAL CANCELLATION)
    // -----------------------------------------------------------------
    console.log("\n=== 5. FAILED -> CANCELLED (ARCHIVAL CANCELLATION) TESTS ===");

    // Fail it again first
    await refundService.failRefund(adminUser.id, refund3.id, {
      failure_reason: "Customer unreachable for 7 days",
    });

    // Attempting to cancel a PENDING or PROCESSING refund rejected
    const fixture4 = await createOrderFixture("test-p4s42-ord4", 560.0, 560.0);
    const refund4Pending = await prisma.refundRequest.create({
      data: {
        paymentId: fixture4.payment.id,
        parentOrderId: fixture4.parentOrder.id,
        subOrderId: fixture4.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Test cancel non-failed",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.KHALTI,
      },
    });

    let cancelPendingCaught = false;
    try {
      await refundService.cancelRefund(adminUser.id, refund4Pending.id, {
        cancellation_reason: "Attempt cancel pending",
      });
    } catch (err: any) {
      cancelPendingCaught = err.statusCode === 422 && err.code === "INVALID_STATUS_TRANSITION";
    }
    assert(cancelPendingCaught, "Cancelling a non-FAILED refund request rejected with HTTP 422");

    // Cancel failed refund 3
    const cancelled3 = await refundService.cancelRefund(adminUser.id, refund3.id, {
      cancellation_reason: "Customer accepted store credit coupon instead",
    });

    assert(cancelled3.status === RefundRequestStatus.FAILED, "Status remains FAILED preserving DB enum");
    assert(
      cancelled3.failureReason?.startsWith("CANCELLED: Customer accepted store credit coupon instead"),
      "Archival cancellation reason stored in failureReason"
    );

    // Attempting to retry a cancelled refund rejected with HTTP 422
    let retryCancelledCaught = false;
    try {
      await refundService.retryRefund(adminUser.id, refund3.id);
    } catch (err: any) {
      retryCancelledCaught = err.statusCode === 422 && err.code === "REFUND_ALREADY_CANCELLED";
    }
    assert(retryCancelledCaught, "Retrying a cancelled refund request rejected with HTTP 422");

    // Attempting to cancel an already cancelled refund rejected with HTTP 422
    let dupCancelCaught = false;
    try {
      await refundService.cancelRefund(adminUser.id, refund3.id, {
        cancellation_reason: "Duplicate cancel attempt",
      });
    } catch (err: any) {
      dupCancelCaught = err.statusCode === 422 && err.code === "REFUND_ALREADY_CANCELLED";
    }
    assert(dupCancelCaught, "Cancelling an already cancelled refund request rejected with HTTP 422");

    // -----------------------------------------------------------------
    // 6. PARTIAL REFUND & PAYMENT VERIFICATION STATUS
    // -----------------------------------------------------------------
    console.log("\n=== 6. PARTIAL REFUND & PAYMENT STATUS TESTS ===");

    // Order with 990 NPR total (receipt: 990 NPR)
    const fixture5 = await createOrderFixture("test-p4s42-ord5", 990.0, 990.0);
    const refund5Partial = await prisma.refundRequest.create({
      data: {
        paymentId: fixture5.payment.id,
        parentOrderId: fixture5.parentOrder.id,
        subOrderId: fixture5.subOrder.id,
        amount: new Prisma.Decimal("430.00"),
        reason: "Partial order cancellation",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.KHALTI,
      },
    });

    await refundService.processRefund(adminUser.id, refund5Partial.id);
    const completedPartial = await refundService.completeRefund(adminUser.id, refund5Partial.id, {
      refund_method: PaymentMethod.KHALTI,
      refund_reference: "REF-PARTIAL-430",
    });

    assert(completedPartial.payment?.verificationStatus === PaymentVerificationStatus.PARTIALLY_REFUNDED, "Payment verificationStatus is PARTIALLY_REFUNDED");
    assert(completedPartial.payment?.actualNetCashReceived === 560.0, "Actual net cash received is 560.00 NPR (990 - 430)");
    assert(completedPartial.payment?.availableRefundableFunds === 560.0, "Available refundable funds is 560.00 NPR");

    // -----------------------------------------------------------------
    // 7. INSUFFICIENT REFUNDABLE FUNDS & COMPETING COMMITMENTS
    // -----------------------------------------------------------------
    console.log("\n=== 7. INSUFFICIENT FUNDS & COMPETING COMMITMENTS TESTS ===");

    // Create an order with 500 NPR receipt
    const fixture6 = await createOrderFixture("test-p4s42-ord6", 500.0, 500.0);

    // Create Request A: 300 NPR
    const reqA = await prisma.refundRequest.create({
      data: {
        paymentId: fixture6.payment.id,
        parentOrderId: fixture6.parentOrder.id,
        subOrderId: fixture6.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "Competing request A",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    // Request A processes: 300 NPR reserved -> 200 NPR available
    await refundService.processRefund(adminUser.id, reqA.id);

    // Create Request B: 300 NPR (300 + 300 = 600 > 500 total cash)
    const reqB = await prisma.refundRequest.create({
      data: {
        paymentId: fixture6.payment.id,
        parentOrderId: fixture6.parentOrder.id,
        subOrderId: fixture6.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "Competing request B",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    // Request B attempts process: only 200 available -> rejected
    let reqBInsufficientCaught = false;
    try {
      await refundService.processRefund(adminUser.id, reqB.id);
    } catch (err: any) {
      reqBInsufficientCaught = err.statusCode === 422 && err.code === "INSUFFICIENT_REFUNDABLE_FUNDS";
    }
    assert(reqBInsufficientCaught, "Request B rejected with INSUFFICIENT_REFUNDABLE_FUNDS when competing with Request A");

    // Fail Request A -> releases its 300 NPR commitment
    await refundService.failRefund(adminUser.id, reqA.id, {
      failure_reason: "Failed due to customer invalid wallet",
    });

    // Now Request B can process successfully
    const reqBProcessed = await refundService.processRefund(adminUser.id, reqB.id);
    assert(reqBProcessed.status === RefundRequestStatus.PROCESSING, "Request B successfully processed after Request A released commitment");

    // Request A attempts to retry: 300 NPR required, but only 200 uncommitted available -> rejected
    let retryInsufficientCaught = false;
    try {
      await refundService.retryRefund(adminUser.id, reqA.id);
    } catch (err: any) {
      retryInsufficientCaught = err.statusCode === 422 && err.code === "INSUFFICIENT_REFUNDABLE_FUNDS";
    }
    assert(retryInsufficientCaught, "Retrying Request A rejected with INSUFFICIENT_REFUNDABLE_FUNDS while Request B holds reservation");

    // Complete Request B
    await refundService.completeRefund(adminUser.id, reqB.id, {
      refund_method: PaymentMethod.ESEWA,
      refund_reference: "REF-REQ-B-SUCCESS",
    });

    // -----------------------------------------------------------------
    // 8. POSTGRESQL TRIGGER ENFORCEMENT
    // -----------------------------------------------------------------
    console.log("\n=== 8. POSTGRESQL TRIGGER ENFORCEMENT TESTS ===");

    // Attempt direct SQL insert of REFUND transaction on non-completed request
    const fixture7 = await createOrderFixture("test-p4s42-ord7", 560.0, 560.0);
    const refund7Pending = await prisma.refundRequest.create({
      data: {
        paymentId: fixture7.payment.id,
        parentOrderId: fixture7.parentOrder.id,
        subOrderId: fixture7.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Test trigger block",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    let triggerNonCompletedBlocked = false;
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by
        ) VALUES (
          ${fixture7.payment.id}::uuid,
          'REFUND'::transaction_type_enum,
          560.00,
          'ESEWA'::payment_method_enum,
          'RAW-SQL-REFUND-NONCOMPLETED',
          ${refund7Pending.id}::uuid,
          ${adminUser.id}::uuid
        );
      `;
    } catch (err: any) {
      triggerNonCompletedBlocked = true;
    }
    assert(triggerNonCompletedBlocked, "PostgreSQL trigger trg_validate_payment_refund_transaction blocked REFUND for non-completed request");

    // Attempt direct SQL insert of REFUND transaction with amount mismatch
    await refundService.processRefund(adminUser.id, refund7Pending.id);
    await prisma.refundRequest.update({
      where: { id: refund7Pending.id },
      data: { status: RefundRequestStatus.COMPLETED },
    });

    let triggerAmountMismatchBlocked = false;
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by
        ) VALUES (
          ${fixture7.payment.id}::uuid,
          'REFUND'::transaction_type_enum,
          999.00, -- Mismatch with 560.00
          'ESEWA'::payment_method_enum,
          'RAW-SQL-REFUND-MISMATCH',
          ${refund7Pending.id}::uuid,
          ${adminUser.id}::uuid
        );
      `;
    } catch (err: any) {
      triggerAmountMismatchBlocked = true;
    }
    assert(triggerAmountMismatchBlocked, "PostgreSQL trigger trg_validate_payment_refund_transaction blocked amount mismatch");

    // -----------------------------------------------------------------
    // 9. ACID ATOMICITY & ROLLBACK ON FAULT INJECTION
    // -----------------------------------------------------------------
    console.log("\n=== 9. ACID ATOMICITY & ROLLBACK TESTS ===");

    const fixture8 = await createOrderFixture("test-p4s42-ord8", 560.0, 560.0);
    const refund8 = await prisma.refundRequest.create({
      data: {
        paymentId: fixture8.payment.id,
        parentOrderId: fixture8.parentOrder.id,
        subOrderId: fixture8.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Test atomic rollback",
        status: RefundRequestStatus.PENDING,
        requestedBy: customerUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    await refundService.processRefund(adminUser.id, refund8.id);

    // Inject fault during audit logging of completion
    RefundTestFaultInjector.setFault("during_refund_audit");
    let faultCaught = false;
    try {
      await refundService.completeRefund(adminUser.id, refund8.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-FAULT-TEST",
      });
    } catch (err: any) {
      faultCaught = err.message.includes("[TEST_FAULT_INJECTION]");
    } finally {
      RefundTestFaultInjector.setFault(null);
    }
    assert(faultCaught, "Fault injection triggered rollback in completeRefund");

    // Verify refund status remained PROCESSING
    const refund8AfterFault = await prisma.refundRequest.findUnique({ where: { id: refund8.id } });
    assert(refund8AfterFault?.status === RefundRequestStatus.PROCESSING, "RefundRequest status remained PROCESSING after rollback");

    // Verify no REFUND transaction was committed
    const tx8AfterFault = await prisma.paymentTransaction.findMany({ where: { refundRequestId: refund8.id } });
    assert(tx8AfterFault.length === 0, "No payment transaction committed after rollback");

    // Verify payment status remained VERIFIED (not REFUNDED)
    const payment8AfterFault = await prisma.payment.findUnique({ where: { id: fixture8.payment.id } });
    assert(payment8AfterFault?.verificationStatus === PaymentVerificationStatus.VERIFIED, "Payment status remained VERIFIED after rollback");

    // Now complete successfully without fault
    const completed8 = await refundService.completeRefund(adminUser.id, refund8.id, {
      refund_method: PaymentMethod.ESEWA,
      refund_reference: "REF-RETRY-AFTER-FAULT",
    });
    assert(completed8.status === RefundRequestStatus.COMPLETED, "Refund completed successfully after fault cleared");

    // -----------------------------------------------------------------
    // 10. CONCURRENCY & SERIALIZATION INTEGRITY
    // -----------------------------------------------------------------
    console.log("\n=== 10. CONCURRENCY & SERIALIZATION INTEGRITY TESTS ===");

    const fixture9 = await createOrderFixture("test-p4s42-ord9", 560.0, 560.0);
    const refund9 = await prisma.refundRequest.create({
      data: {
        paymentId: fixture9.payment.id,
        parentOrderId: fixture9.parentOrder.id,
        subOrderId: fixture9.subOrder.id,
        amount: new Prisma.Decimal("560.00"),
        reason: "Test concurrent completion",
        status: RefundRequestStatus.PROCESSING,
        requestedBy: customerUser.id,
        processedBy: adminUser.id,
        refundMethod: PaymentMethod.ESEWA,
      },
    });

    // Send two concurrent completeRefund calls
    const [resultA, resultB] = await Promise.allSettled([
      refundService.completeRefund(adminUser.id, refund9.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-CONC-A",
      }),
      refundService.completeRefund(adminUser.id, refund9.id, {
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-CONC-B",
      }),
    ]);

    const oneFulfilled = (resultA.status === "fulfilled" && resultB.status === "rejected") ||
                         (resultB.status === "fulfilled" && resultA.status === "rejected");
    assert(oneFulfilled, "Exactly one concurrent completion succeeds while the other is rejected");

    const loserError = resultA.status === "rejected" ? resultA.reason : (resultB as PromiseRejectedResult).reason;
    assert(loserError?.code === "REFUND_ALREADY_COMPLETED" || loserError?.statusCode === 422, "Concurrent loser received REFUND_ALREADY_COMPLETED");

    // -----------------------------------------------------------------
    // 11. LIST & QUERY TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 11. LIST & QUERY TESTS ===");

    const listAll = await refundService.listRefundRequests({});
    assert(listAll.total >= 5, "List refunds returned all created refund requests");
    assert(listAll.refunds.length > 0, "List refunds contains array of records");

    const listCompleted = await refundService.listRefundRequests({ status: RefundRequestStatus.COMPLETED });
    assert(listCompleted.refunds.every((r) => r.status === RefundRequestStatus.COMPLETED), "Filter by status COMPLETED returns only completed records");

    // -----------------------------------------------------------------
    // 12. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES
    // -----------------------------------------------------------------
    console.log("\n=== 12. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES ===");
    await cleanupStage442Data();

    const [
      usersCount,
      refreshTokensCount,
      restaurantsCount,
      categoriesCount,
      menuItemsCount,
      addressesCount,
      favItemsCount,
      favRestosCount,
      parentOrdersCount,
      subOrdersCount,
      orderItemsCount,
      paymentsCount,
      adjustmentsCount,
      transactionsCount,
      refundsCount,
      reviewsCount,
      auditLogsCount,
    ] = await Promise.all([
      prisma.user.count({ where: { email: { startsWith: "p4s42." } } }),
      prisma.refreshToken.count({ where: { user: { email: { startsWith: "p4s42." } } } }),
      prisma.restaurant.count({ where: { slug: { startsWith: "p4s42-" } } }),
      prisma.category.count({ where: { restaurant: { slug: { startsWith: "p4s42-" } } } }),
      prisma.menuItem.count({ where: { restaurant: { slug: { startsWith: "p4s42-" } } } }),
      prisma.customerAddress.count({ where: { customer: { email: { startsWith: "p4s42." } } } }),
      prisma.customerFavoriteItem.count({ where: { customer: { email: { startsWith: "p4s42." } } } }),
      prisma.customerFavoriteRestaurant.count({ where: { customer: { email: { startsWith: "p4s42." } } } }),
      prisma.parentOrder.count({ where: { customer: { email: { startsWith: "p4s42." } } } }),
      prisma.restaurantSubOrder.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s42." } } } } }),
      prisma.orderItem.count({ where: { subOrder: { restaurant: { slug: { startsWith: "p4s42-" } } } } }),
      prisma.payment.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s42." } } } } }),
      prisma.paymentAdjustment.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s42." } } } } } }),
      prisma.paymentTransaction.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s42." } } } } } }),
      prisma.refundRequest.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s42." } } } } }),
      prisma.review.count({ where: { customer: { email: { startsWith: "p4s42." } } } }),
      prisma.auditLog.count({ where: { user: { email: { startsWith: "p4s42." } } } }),
    ]);

    const totalLingeringRecords =
      usersCount +
      refreshTokensCount +
      restaurantsCount +
      categoriesCount +
      menuItemsCount +
      addressesCount +
      favItemsCount +
      favRestosCount +
      parentOrdersCount +
      subOrdersCount +
      orderItemsCount +
      paymentsCount +
      adjustmentsCount +
      transactionsCount +
      refundsCount +
      reviewsCount +
      auditLogsCount;

    assert(
      totalLingeringRecords === 0,
      `All 17 application tables verified clean after test teardown (lingering records: ${totalLingeringRecords})`
    );

  } finally {
    RefundTestFaultInjector.setFault(null);
    await cleanupStage442Data();
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`STAGE 4.4.2 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage442Tests().catch((err) => {
  console.error("Stage 4.4.2 Test execution failed:", err);
  process.exit(1);
});
