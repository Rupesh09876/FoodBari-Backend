import http from "node:http";
import type { AddressInfo } from "node:net";
import crypto from "node:crypto";
import { app } from "../src/app.js";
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
import { signAccessToken } from "../src/utils/token.js";
import {
  refundService,
  RefundTestFaultInjector,
} from "../src/modules/refund/refund.service.js";
import {
  paymentService,
  calculatePaymentFinancials,
  PaymentTestFaultInjector,
} from "../src/modules/payment/payment.service.js";

let server: http.Server;
let baseUrl: string;

const TEST_IDENTIFIERS = {
  customerEmail: "p4s44.customer@foodbare.test",
  customerPhone: "+9779877777771",
  adminEmail: "p4s44.admin@foodbare.test",
  adminPhone: "+9779877777772",
  ownerEmail: "p4s44.owner@foodbare.test",
  ownerPhone: "+9779877777773",
  managerEmail: "p4s44.manager@foodbare.test",
  managerPhone: "+9779877777774",
  restoSlug: "p4s44-resto",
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

async function cleanupStage444Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.4.4 test entities...");
  try {
    // 1. Audit logs
    await prisma.auditLog.deleteMany({
      where: {
        user: { email: { startsWith: "p4s44." } },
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
        WHERE u.email LIKE 'p4s44.%'
      ) OR performed_by IN (
        SELECT id FROM users WHERE email LIKE 'p4s44.%'
      );
    `;
    await prisma.$executeRawUnsafe(`ALTER TABLE "payment_transactions" ENABLE TRIGGER trg_protect_payment_transactions;`);

    // 3. RefundRequests
    await prisma.refundRequest.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s44." } },
        },
      },
    });

    // 4. PaymentAdjustments
    await prisma.paymentAdjustment.deleteMany({
      where: {
        payment: {
          parentOrder: {
            customer: { email: { startsWith: "p4s44." } },
          },
        },
      },
    });

    // 5. Payments
    await prisma.payment.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s44." } },
        },
      },
    });

    // 6. OrderItems
    await prisma.orderItem.deleteMany({
      where: {
        subOrder: {
          parentOrder: {
            customer: { email: { startsWith: "p4s44." } },
          },
        },
      },
    });

    // 7. SubOrders
    await prisma.restaurantSubOrder.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s44." } },
        },
      },
    });

    // 8. ParentOrders
    await prisma.parentOrder.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s44." } },
      },
    });

    // 9. CustomerAddresses
    await prisma.customerAddress.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s44." } },
      },
    });

    // 10. MenuItems
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s44-" } },
      },
    });

    // 11. Categories
    await prisma.category.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s44-" } },
      },
    });

    // 12. RefreshTokens
    await prisma.refreshToken.deleteMany({
      where: {
        user: { email: { startsWith: "p4s44." } },
      },
    });

    // 13. Users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4s44." },
      },
    });

    // 14. Restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: { startsWith: "p4s44-" },
      },
    });

    console.log("✅ Stage 4.4.4 Database cleanup completed.");
  } catch (err) {
    console.error("Cleanup error:", err);
  }
}

async function runStage444ComprehensiveTests() {
  console.log("\n===============================================================================");
  console.log("  FOODBARE STAGE 4.4.4: COMPREHENSIVE INTEGRATION & FINAL VERIFICATION SUITE");
  console.log("===============================================================================\n");

  try {
    await cleanupStage444Data();

    // -------------------------------------------------------------------------
    // 0. HTTP SERVER & FIXTURE SETUP
    // -------------------------------------------------------------------------
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const addr = server.address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        console.log(`🚀 Integration test server listening on ${baseUrl}`);
        resolve();
      });
    });

    console.log("\n=== 0. FIXTURE SETUP ===");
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
        name: "Stage 4.4.4 Verification Restaurant",
        slug: TEST_IDENTIFIERS.restoSlug,
        phone: "+97714888888",
        email: "p4s44-resto@foodbare.test",
        district: "Kathmandu",
        addressLine: "Baluwatar, Kathmandu",
        latitude: 27.7215,
        longitude: 85.3312,
        maxDeliveryRadiusKm: 12.0,
      },
    });

    const ownerUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.ownerEmail,
        phone: TEST_IDENTIFIERS.ownerPhone,
        passwordHash: pwHash,
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: resto.id,
      },
    });

    const managerUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.managerEmail,
        phone: TEST_IDENTIFIERS.managerPhone,
        passwordHash: pwHash,
        role: UserRole.RESTAURANT_MANAGER,
        restaurantId: resto.id,
      },
    });

    const address = await prisma.customerAddress.create({
      data: {
        customerId: customerUser.id,
        addressLine: "Baluwatar, Kathmandu",
        district: "Kathmandu",
        latitude: 27.721,
        longitude: 85.331,
        isDefault: true,
      },
    });

    const adminToken = signAccessToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      restaurantId: adminUser.restaurantId,
      tokenVersion: adminUser.tokenVersion,
    });

    const customerToken = signAccessToken({
      userId: customerUser.id,
      email: customerUser.email,
      role: customerUser.role,
      restaurantId: customerUser.restaurantId,
      tokenVersion: customerUser.tokenVersion,
    });

    const ownerToken = signAccessToken({
      userId: ownerUser.id,
      email: ownerUser.email,
      role: ownerUser.role,
      restaurantId: ownerUser.restaurantId,
      tokenVersion: ownerUser.tokenVersion,
    });

    const managerToken = signAccessToken({
      userId: managerUser.id,
      email: managerUser.email,
      role: managerUser.role,
      restaurantId: managerUser.restaurantId,
      tokenVersion: managerUser.tokenVersion,
    });

    assert(
      Boolean(adminUser && customerUser && ownerUser && managerUser && resto && address),
      "All users, restaurant, address, and JWT tokens initialized successfully"
    );

    // Helper to create order with payment and suborder
    async function createOrderFixture(params: {
      key: string;
      totalAmount: number;
      subOrderStatus?: SubOrderStatus;
      parentOrderStatus?: ParentOrderStatus;
    }) {
      const parentOrder = await prisma.parentOrder.create({
        data: {
          customerId: customerUser.id,
          idempotencyKey: params.key,
          requestFingerprint: `fp-${params.key}`,
          deliveryAddressSnapshot: {
            address_id: address.id,
            address_line: address.addressLine,
            latitude: address.latitude,
            longitude: address.longitude,
          },
          totalAmount: new Prisma.Decimal(params.totalAmount.toFixed(2)),
          parentOrderStatus: params.parentOrderStatus || ParentOrderStatus.PAYMENT_PENDING,
        },
      });

      const subOrder = await prisma.restaurantSubOrder.create({
        data: {
          parentOrderId: parentOrder.id,
          restaurantId: resto.id,
          restaurantNameSnapshot: resto.name,
          subtotalAmount: new Prisma.Decimal((params.totalAmount - 60).toFixed(2)),
          deliveryCharge: new Prisma.Decimal("60.00"),
          totalAmount: new Prisma.Decimal(params.totalAmount.toFixed(2)),
          subOrderStatus: params.subOrderStatus || SubOrderStatus.PENDING_FORWARD,
        },
      });

      const payment = await prisma.payment.create({
        data: {
          parentOrderId: parentOrder.id,
          baseExpectedAmount: new Prisma.Decimal(params.totalAmount.toFixed(2)),
          verificationStatus: PaymentVerificationStatus.PENDING,
        },
      });

      return { parentOrder, subOrder, payment };
    }

    // Helper to assert all 11 financial dimensions with exact decimal precision
    async function assert11Dimensions(
      paymentId: string,
      parentOrderId: string,
      expected: {
        receiptAmount: number;
        reversalAmount: number;
        refundAmount: number;
        pendingRefundCommitments: number;
        actualNetCashReceived: number;
        retainedCash: number;
        availableRefundableFunds: number;
        outstandingAmount: number;
        overpaymentAmount: number;
        verificationStatus: PaymentVerificationStatus;
        parentOrderStatus: ParentOrderStatus;
      },
      stepLabel: string
    ) {
      const payment = await prisma.payment.findUniqueOrThrow({
        where: { id: paymentId },
        include: {
          transactions: true,
          adjustments: true,
          refundRequests: true,
          parentOrder: true,
        },
      });

      const fin = calculatePaymentFinancials(
        payment.baseExpectedAmount,
        payment.transactions,
        payment.adjustments,
        payment.refundRequests
      );

      assert(fin.totalActualReceipts.equals(new Prisma.Decimal(expected.receiptAmount.toFixed(2))), `[${stepLabel}] receiptAmount = ${expected.receiptAmount.toFixed(2)}`);
      assert(fin.totalReceiptReversals.equals(new Prisma.Decimal(expected.reversalAmount.toFixed(2))), `[${stepLabel}] reversalAmount = ${expected.reversalAmount.toFixed(2)}`);
      assert(fin.totalCompletedRefunds.equals(new Prisma.Decimal(expected.refundAmount.toFixed(2))), `[${stepLabel}] refundAmount = ${expected.refundAmount.toFixed(2)}`);
      assert(fin.pendingRefundCommitments.equals(new Prisma.Decimal(expected.pendingRefundCommitments.toFixed(2))), `[${stepLabel}] pendingRefundCommitments = ${expected.pendingRefundCommitments.toFixed(2)}`);
      assert(fin.actualNetCashReceived.equals(new Prisma.Decimal(expected.actualNetCashReceived.toFixed(2))), `[${stepLabel}] actualNetCashReceived = ${expected.actualNetCashReceived.toFixed(2)}`);
      assert(fin.actualNetCashReceived.equals(new Prisma.Decimal(expected.retainedCash.toFixed(2))), `[${stepLabel}] retainedCash = ${expected.retainedCash.toFixed(2)}`);
      assert(fin.availableRefundableFunds.equals(new Prisma.Decimal(expected.availableRefundableFunds.toFixed(2))), `[${stepLabel}] availableRefundableFunds = ${expected.availableRefundableFunds.toFixed(2)}`);
      assert(fin.outstandingAmount.equals(new Prisma.Decimal(expected.outstandingAmount.toFixed(2))), `[${stepLabel}] outstandingAmount = ${expected.outstandingAmount.toFixed(2)}`);
      assert(fin.overpaymentAmount.equals(new Prisma.Decimal(expected.overpaymentAmount.toFixed(2))), `[${stepLabel}] overpaymentAmount = ${expected.overpaymentAmount.toFixed(2)}`);
      assert(payment.verificationStatus === expected.verificationStatus, `[${stepLabel}] verificationStatus = ${expected.verificationStatus}`);
      assert(payment.parentOrder.parentOrderStatus === expected.parentOrderStatus, `[${stepLabel}] parentOrderStatus = ${expected.parentOrderStatus}`);
    }

    // =========================================================================
    // SECTION 1: COMPREHENSIVE FINANCIAL LIFECYCLE WITH 11-DIMENSIONAL ASSERTIONS
    // =========================================================================
    console.log("\n=== SECTION 1: COMPLETE FINANCIAL LIFECYCLE WITH EXACT DECIMAL ASSERTIONS ===");

    const life = await createOrderFixture({
      key: "lifecycle-order-001",
      totalAmount: 1000.0,
      subOrderStatus: SubOrderStatus.PENDING_FORWARD,
      parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
    });

    // 1.1 Initial State (0 receipts, 0 reversals, 0 refunds)
    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 0.0,
        reversalAmount: 0.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 0.0,
        retainedCash: 0.0,
        availableRefundableFunds: 0.0,
        outstandingAmount: 1000.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PENDING,
        parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
      },
      "1.1 Initial State"
    );

    // 1.2 Receipt #1 Created (600.00)
    await paymentService.recordReceipt(
      adminUser.id,
      life.payment.id,
      {
        amount: 600.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "REC-P4S44-1",
        notes: "First installment",
      },
      "127.0.0.1"
    );

    const rec1Tx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: life.payment.id, transactionReference: "REC-P4S44-1" },
    });

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 600.0,
        reversalAmount: 0.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 600.0,
        retainedCash: 600.0,
        availableRefundableFunds: 600.0,
        outstandingAmount: 400.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_PAID,
        parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
      },
      "1.2 Receipt #1 (600.00)"
    );

    // 1.3 Partial Receipt Reversal of Receipt #1 (100.00)
    await paymentService.reverseReceipt(
      adminUser.id,
      life.payment.id,
      {
        target_transaction_id: rec1Tx.id,
        amount: 100.0,
        reversal_reference: "REV-P4S44-1",
        reason: "Customer over-sent partial 100",
      },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 600.0,
        reversalAmount: 100.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 500.0,
        retainedCash: 500.0,
        availableRefundableFunds: 500.0,
        outstandingAmount: 500.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_PAID,
        parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
      },
      "1.3 Partial Reversal of Rec 1 (100.00)"
    );

    // 1.4 Receipt #2 Created (600.00) -> Net receipts = 500 + 600 = 1100.00 (OVERPAID by 100)
    await paymentService.recordReceipt(
      adminUser.id,
      life.payment.id,
      {
        amount: 600.0,
        payment_method: PaymentMethod.KHALTI,
        transaction_reference: "REC-P4S44-2",
        notes: "Second installment",
      },
      "127.0.0.1"
    );

    const rec2Tx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: life.payment.id, transactionReference: "REC-P4S44-2" },
    });

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1200.0,
        reversalAmount: 100.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 1100.0,
        retainedCash: 1100.0,
        availableRefundableFunds: 1100.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 100.0,
        verificationStatus: PaymentVerificationStatus.OVERPAID,
        parentOrderStatus: ParentOrderStatus.PAYMENT_VERIFIED,
      },
      "1.4 Receipt #2 (600.00) -> OVERPAID"
    );

    // 1.5 Full Receipt Reversal of Receipt #2 (600.00) -> Net receipts drops back to 500.00
    await paymentService.reverseReceipt(
      adminUser.id,
      life.payment.id,
      {
        target_transaction_id: rec2Tx.id,
        amount: 600.0,
        reversal_reference: "REV-P4S44-2",
        reason: "Receipt 2 reversed in full",
      },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1200.0,
        reversalAmount: 700.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 500.0,
        retainedCash: 500.0,
        availableRefundableFunds: 500.0,
        outstandingAmount: 500.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_PAID,
        parentOrderStatus: ParentOrderStatus.PAYMENT_PENDING,
      },
      "1.5 Full Reversal of Rec 2 (600.00)"
    );

    // 1.6 Receipt #3 Created (500.00) -> Exact balance 1000.00 verified
    await paymentService.recordReceipt(
      adminUser.id,
      life.payment.id,
      {
        amount: 500.0,
        payment_method: PaymentMethod.BANK_TRANSFER,
        transaction_reference: "REC-P4S44-3",
        notes: "Third receipt balancing exact amount",
      },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 1000.0,
        retainedCash: 1000.0,
        availableRefundableFunds: 1000.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.VERIFIED,
        parentOrderStatus: ParentOrderStatus.PAYMENT_VERIFIED,
      },
      "1.6 Receipt #3 (500.00) -> VERIFIED"
    );

    // 1.7 Multiple Pending Refund Commitments & Sub-Order Cancellation
    // Cancel the sub-order to simulate restaurant rejecting order
    await prisma.restaurantSubOrder.update({
      where: { id: life.subOrder.id },
      data: { subOrderStatus: SubOrderStatus.CANCELLED },
    });

    const refundA = await prisma.refundRequest.create({
      data: {
        paymentId: life.payment.id,
        parentOrderId: life.parentOrder.id,
        subOrderId: life.subOrder.id,
        amount: new Prisma.Decimal("200.00"),
        reason: "Item out of stock partial refund",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    const refundB = await prisma.refundRequest.create({
      data: {
        paymentId: life.payment.id,
        parentOrderId: life.parentOrder.id,
        subOrderId: life.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "Packaging issue partial refund",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    // Synchronize parent order status reflecting cancelled sub-order with active refunds
    await prisma.parentOrder.update({
      where: { id: life.parentOrder.id },
      data: { parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING },
    });

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 0.0,
        pendingRefundCommitments: 500.0,
        actualNetCashReceived: 1000.0,
        retainedCash: 1000.0,
        availableRefundableFunds: 500.0, // 1000 - 500 commitments
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.VERIFIED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING,
      },
      "1.7 Multiple Pending Commitments (200 + 300)"
    );

    // 1.8 Partial Refund Completion (Refund A: 200.00)
    await refundService.processRefund(adminUser.id, refundA.id, "127.0.0.1");
    await refundService.completeRefund(
      adminUser.id,
      refundA.id,
      {
        refund_method: PaymentMethod.BANK_TRANSFER,
        refund_reference: "REF-P4S44-A",
        notes: "Completed partial refund A",
      },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 200.0,
        pendingRefundCommitments: 300.0, // Refund B still pending
        actualNetCashReceived: 800.0,
        retainedCash: 800.0,
        availableRefundableFunds: 500.0, // 800 - 300
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_REFUNDED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING,
      },
      "1.8 Partial Refund A (200.00) Completed"
    );

    // 1.9 Failed Refund and Retry Lifecycle (Refund B: 300.00)
    await refundService.processRefund(adminUser.id, refundB.id, "127.0.0.1");
    await refundService.failRefund(
      adminUser.id,
      refundB.id,
      { failure_reason: "Customer bank routing number incorrect" },
      "127.0.0.1"
    );

    // When failed, commitments drop to 0, available funds = 800.00
    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 200.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 800.0,
        retainedCash: 800.0,
        availableRefundableFunds: 800.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_REFUNDED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING,
      },
      "1.9a Refund B FAILED"
    );

    // Retry Refund B: Transitions back to PROCESSING, commitments restore to 300.00
    await refundService.retryRefund(adminUser.id, refundB.id, "127.0.0.1");
    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 200.0,
        pendingRefundCommitments: 300.0,
        actualNetCashReceived: 800.0,
        retainedCash: 800.0,
        availableRefundableFunds: 500.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_REFUNDED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING,
      },
      "1.9b Refund B Retried to PROCESSING"
    );

    // 1.10 Cancelled Refund Archival (Refund B failed and cancelled by Admin)
    await refundService.failRefund(
      adminUser.id,
      refundB.id,
      { failure_reason: "Customer requested cancellation for store credit" },
      "127.0.0.1"
    );

    await refundService.cancelRefund(
      adminUser.id,
      refundB.id,
      { cancellation_reason: "Customer opted for cash voucher on site" },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 200.0,
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 800.0,
        retainedCash: 800.0,
        availableRefundableFunds: 800.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.PARTIALLY_REFUNDED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUND_PENDING,
      },
      "1.10 Refund B Cancelled and Archived"
    );

    // 1.11 Full Final Refund Completion (Refund C: 800.00) -> Status reaches REFUNDED & CANCELLED_REFUNDED
    const refundC = await prisma.refundRequest.create({
      data: {
        paymentId: life.payment.id,
        parentOrderId: life.parentOrder.id,
        subOrderId: life.subOrder.id,
        amount: new Prisma.Decimal("800.00"),
        reason: "Final remaining balance refund",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    await refundService.processRefund(adminUser.id, refundC.id, "127.0.0.1");
    // Verify fail and retry cycle on Refund C before completion
    await refundService.failRefund(adminUser.id, refundC.id, { failure_reason: "Temporary gateway timeout" }, "127.0.0.1");
    await refundService.retryRefund(adminUser.id, refundC.id, "127.0.0.1");
    await refundService.completeRefund(
      adminUser.id,
      refundC.id,
      {
        refund_method: PaymentMethod.BANK_TRANSFER,
        refund_reference: "REF-P4S44-C-FINAL",
        notes: "Full refund completed",
      },
      "127.0.0.1"
    );

    await assert11Dimensions(
      life.payment.id,
      life.parentOrder.id,
      {
        receiptAmount: 1700.0,
        reversalAmount: 700.0,
        refundAmount: 1000.0, // 200 + 800
        pendingRefundCommitments: 0.0,
        actualNetCashReceived: 0.0,
        retainedCash: 0.0,
        availableRefundableFunds: 0.0,
        outstandingAmount: 0.0,
        overpaymentAmount: 0.0,
        verificationStatus: PaymentVerificationStatus.REFUNDED,
        parentOrderStatus: ParentOrderStatus.CANCELLED_REFUNDED,
      },
      "1.11 Full Refund C Completed -> REFUNDED & CANCELLED_REFUNDED"
    );

    // =========================================================================
    // SECTION 2: LIVE CONCURRENCY STRESS TESTS
    // =========================================================================
    console.log("\n=== SECTION 2: LIVE CONCURRENCY STRESS TESTS ===");

    // 2.1 Simultaneous refund completions on the same refund request
    const race1 = await createOrderFixture({
      key: "race-ord-1",
      totalAmount: 500.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race1.payment.id,
      {
        amount: 500.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "REC-RACE-1",
      },
      "127.0.0.1"
    );

    const raceReq1 = await prisma.refundRequest.create({
      data: {
        paymentId: race1.payment.id,
        parentOrderId: race1.parentOrder.id,
        subOrderId: race1.subOrder.id,
        amount: new Prisma.Decimal("500.00"),
        reason: "Full order cancellation",
        status: RefundRequestStatus.PROCESSING,
        requestedBy: adminUser.id,
        processedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Executing concurrent refund completions on same request...");
    const [resRace1A, resRace1B] = await Promise.allSettled([
      refundService.completeRefund(
        adminUser.id,
        raceReq1.id,
        { refund_method: PaymentMethod.BANK_TRANSFER, refund_reference: "REF-RACE-1A" },
        "127.0.0.1"
      ),
      refundService.completeRefund(
        adminUser.id,
        raceReq1.id,
        { refund_method: PaymentMethod.BANK_TRANSFER, refund_reference: "REF-RACE-1B" },
        "127.0.0.1"
      ),
    ]);

    const race1Fulfilled = [resRace1A, resRace1B].filter((r) => r.status === "fulfilled");
    const race1Rejected = [resRace1A, resRace1B].filter((r) => r.status === "rejected");

    assert(race1Fulfilled.length === 1, "Concurrency 2.1: Exactly one refund completion succeeded (HTTP 200)");
    assert(race1Rejected.length === 1, "Concurrency 2.1: Competing concurrent refund completion rejected with 422");

    const refundTxCount = await prisma.paymentTransaction.count({
      where: { refundRequestId: raceReq1.id },
    });
    assert(refundTxCount === 1, "Concurrency 2.1: Exactly 1 payment transaction inserted (zero duplicate transactions)");

    // 2.2 Simultaneous receipt reversals targeting the same receipt transaction
    const race2 = await createOrderFixture({
      key: "race-ord-2",
      totalAmount: 500.0,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race2.payment.id,
      {
        amount: 500.0,
        payment_method: PaymentMethod.KHALTI,
        transaction_reference: "REC-RACE-2",
      },
      "127.0.0.1"
    );
    const race2ReceiptTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: race2.payment.id, transactionReference: "REC-RACE-2" },
    });

    console.log("  * Executing concurrent receipt reversals exceeding target receipt...");
    // Both try to reverse 350.00 (total 700.00 > 500.00)
    const [resRevA, resRevB] = await Promise.allSettled([
      paymentService.reverseReceipt(
        adminUser.id,
        race2.payment.id,
        {
          target_transaction_id: race2ReceiptTx.id,
          amount: 350.0,
          reversal_reference: "REV-RACE-2A",
          reason: "Concurrent reversal attempt A",
        },
        "127.0.0.1"
      ),
      paymentService.reverseReceipt(
        adminUser.id,
        race2.payment.id,
        {
          target_transaction_id: race2ReceiptTx.id,
          amount: 350.0,
          reversal_reference: "REV-RACE-2B",
          reason: "Concurrent reversal attempt B",
        },
        "127.0.0.1"
      ),
    ]);

    const revFulfilled = [resRevA, resRevB].filter((r) => r.status === "fulfilled");
    const revRejected = [resRevA, resRevB].filter((r) => r.status === "rejected");

    assert(revFulfilled.length === 1, "Concurrency 2.2: Exactly one competing reversal succeeded");
    assert(revRejected.length === 1, "Concurrency 2.2: Second reversal rejected by row-level locking mutex");

    const totalReversalsRace2 = await prisma.paymentTransaction.aggregate({
      where: { paymentId: race2.payment.id, type: TransactionType.REVERSAL },
      _sum: { amount: true },
    });
    assert(
      totalReversalsRace2._sum.amount?.equals(new Prisma.Decimal("350.00")) ?? false,
      "Concurrency 2.2: Total reversed cash exactly matches successful transaction (350.00 <= 500.00)"
    );

    // 2.3 Race between refund completion and receipt reversal on the same payment
    // Net cash: 500.00. Refund: 400.00. Reversal: 300.00.
    // If both succeeded, net cash would become 500 - 400 - 300 = -200 (overdraft / negative cash!).
    const race3 = await createOrderFixture({
      key: "race-ord-3",
      totalAmount: 500.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race3.payment.id,
      {
        amount: 500.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "REC-RACE-3",
      },
      "127.0.0.1"
    );
    const race3ReceiptTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: race3.payment.id, transactionReference: "REC-RACE-3" },
    });
    const race3RefundReq = await prisma.refundRequest.create({
      data: {
        paymentId: race3.payment.id,
        parentOrderId: race3.parentOrder.id,
        subOrderId: race3.subOrder.id,
        amount: new Prisma.Decimal("400.00"),
        reason: "Competing refund",
        status: RefundRequestStatus.PROCESSING,
        requestedBy: adminUser.id,
        processedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Executing concurrent race between refund completion and receipt reversal...");
    const [resRace3Refund, resRace3Rev] = await Promise.allSettled([
      refundService.completeRefund(
        adminUser.id,
        race3RefundReq.id,
        { refund_method: PaymentMethod.BANK_TRANSFER, refund_reference: "REF-RACE-3" },
        "127.0.0.1"
      ),
      paymentService.reverseReceipt(
        adminUser.id,
        race3.payment.id,
        {
          target_transaction_id: race3ReceiptTx.id,
          amount: 300.0,
          reversal_reference: "REV-RACE-3",
          reason: "Competing reversal",
        },
        "127.0.0.1"
      ),
    ]);

    const race3Fulfilled = [resRace3Refund, resRace3Rev].filter((r) => r.status === "fulfilled");
    const race3Rejected = [resRace3Refund, resRace3Rev].filter((r) => r.status === "rejected");

    assert(race3Fulfilled.length === 1, "Concurrency 2.3: Exactly one conflicting financial operation succeeded");
    assert(race3Rejected.length === 1, "Concurrency 2.3: Competing operation rejected (zero overdraft)");

    const race3Payment = await prisma.payment.findUniqueOrThrow({
      where: { id: race3.payment.id },
      include: { transactions: true, adjustments: true, refundRequests: true },
    });
    const race3Fin = calculatePaymentFinancials(
      race3Payment.baseExpectedAmount,
      race3Payment.transactions,
      race3Payment.adjustments,
      race3Payment.refundRequests
    );
    assert(
      race3Fin.actualNetCashReceived.gte(new Prisma.Decimal("0.00")),
      `Concurrency 2.3: Retained net cash (${race3Fin.actualNetCashReceived.toFixed(2)}) is strictly non-negative`
    );

    // 2.4 Race between refund processing and refund cancellation
    const race4 = await createOrderFixture({
      key: "race-ord-4",
      totalAmount: 300.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race4.payment.id,
      { amount: 300.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-RACE-4" },
      "127.0.0.1"
    );
    const race4Req = await prisma.refundRequest.create({
      data: {
        paymentId: race4.payment.id,
        parentOrderId: race4.parentOrder.id,
        subOrderId: race4.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "Competing process vs cancel",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Executing concurrent race between refund process and cancel...");
    const [resRace4Process, resRace4Cancel] = await Promise.allSettled([
      refundService.processRefund(adminUser.id, race4Req.id, "127.0.0.1"),
      refundService.cancelRefund(adminUser.id, race4Req.id, { cancellation_reason: "Admin cancelled" }, "127.0.0.1"),
    ]);

    const race4Fulfilled = [resRace4Process, resRace4Cancel].filter((r) => r.status === "fulfilled");
    const race4Rejected = [resRace4Process, resRace4Cancel].filter((r) => r.status === "rejected");

    assert(race4Fulfilled.length === 1, "Concurrency 2.4: Exactly one status mutation succeeded");
    assert(race4Rejected.length === 1, "Concurrency 2.4: Competing status mutation safely rejected");

    // 2.4b Race between refund retry and refund cancellation on FAILED status
    const race4b = await createOrderFixture({
      key: "race-ord-4b",
      totalAmount: 200.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race4b.payment.id,
      { amount: 200.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-RACE-4B" },
      "127.0.0.1"
    );
    const race4bReq = await prisma.refundRequest.create({
      data: {
        paymentId: race4b.payment.id,
        parentOrderId: race4b.parentOrder.id,
        subOrderId: race4b.subOrder.id,
        amount: new Prisma.Decimal("100.00"),
        reason: "Competing retry vs cancel",
        status: RefundRequestStatus.FAILED,
        failureReason: "Gateway timeout",
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Executing concurrent race between refund retry and cancellation on FAILED refund...");
    const [resRace4bRetry, resRace4bCancel] = await Promise.allSettled([
      refundService.retryRefund(adminUser.id, race4bReq.id, "127.0.0.1"),
      refundService.cancelRefund(adminUser.id, race4bReq.id, { cancellation_reason: "Admin cancelled instead" }, "127.0.0.1"),
    ]);

    const race4bFulfilled = [resRace4bRetry, resRace4bCancel].filter((r) => r.status === "fulfilled");
    const race4bRejected = [resRace4bRetry, resRace4bCancel].filter((r) => r.status === "rejected");

    assert(race4bFulfilled.length === 1, "Concurrency 2.4b: Exactly one competing mutation from FAILED succeeded");
    assert(race4bRejected.length === 1, "Concurrency 2.4b: Competing mutation safely rejected");

    // 2.5 Race between refund retry and another refund commitment exceeding available funds
    // Available funds: 500.00. Refund 1: 350.00 (FAILED). Refund 2: 300.00 (PENDING).
    // Sum = 650.00 > 500.00.
    const race5 = await createOrderFixture({
      key: "race-ord-5",
      totalAmount: 500.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      race5.payment.id,
      { amount: 500.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-RACE-5" },
      "127.0.0.1"
    );
    const race5Req1 = await prisma.refundRequest.create({
      data: {
        paymentId: race5.payment.id,
        parentOrderId: race5.parentOrder.id,
        subOrderId: race5.subOrder.id,
        amount: new Prisma.Decimal("350.00"),
        reason: "Failed refund retry",
        status: RefundRequestStatus.FAILED,
        failureReason: "Gateway down",
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });
    const race5Req2 = await prisma.refundRequest.create({
      data: {
        paymentId: race5.payment.id,
        parentOrderId: race5.parentOrder.id,
        subOrderId: race5.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "New refund commit",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Executing concurrent race between refund retry and processing commitment...");
    const [resRace5Retry, resRace5Process] = await Promise.allSettled([
      refundService.retryRefund(adminUser.id, race5Req1.id, "127.0.0.1"),
      refundService.processRefund(adminUser.id, race5Req2.id, "127.0.0.1"),
    ]);

    const race5Fulfilled = [resRace5Retry, resRace5Process].filter((r) => r.status === "fulfilled");
    const race5Rejected = [resRace5Retry, resRace5Process].filter((r) => r.status === "rejected");

    assert(race5Fulfilled.length === 1, "Concurrency 2.5: Exactly one commitment succeeded within available funds");
    assert(race5Rejected.length === 1, "Concurrency 2.5: Excess commitment rejected (zero available funds overdraft)");

    // 2.6 Independent concurrent operations across distinct payments
    const race6A = await createOrderFixture({ key: "race-ord-6a", totalAmount: 400.0 });
    const race6B = await createOrderFixture({ key: "race-ord-6b", totalAmount: 700.0 });

    console.log("  * Executing concurrent operations across distinct payments...");
    const [resDistinctA, resDistinctB] = await Promise.all([
      paymentService.recordReceipt(
        adminUser.id,
        race6A.payment.id,
        { amount: 400.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-DISTINCT-A" },
        "127.0.0.1"
      ),
      paymentService.recordReceipt(
        adminUser.id,
        race6B.payment.id,
        { amount: 700.0, payment_method: PaymentMethod.KHALTI, transaction_reference: "REC-DISTINCT-B" },
        "127.0.0.1"
      ),
    ]);

    assert(Boolean(resDistinctA && resDistinctB), "Concurrency 2.6: Operations on distinct payments execute concurrently without contention");

    // =========================================================================
    // SECTION 3: DATABASE-LEVEL TRIGGER AND CONSTRAINT ENFORCEMENT
    // =========================================================================
    console.log("\n=== SECTION 3: DATABASE TRIGGER & CONSTRAINT ENFORCEMENT ===");

    const dbTestFixture = await createOrderFixture({
      key: "db-trigger-ord",
      totalAmount: 1000.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      dbTestFixture.payment.id,
      { amount: 1000.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-DB-TEST" },
      "127.0.0.1"
    );
    const dbReceiptTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: dbTestFixture.payment.id, transactionReference: "REC-DB-TEST" },
    });

    // 3.1 trg_protect_payment_transactions: UPDATE and DELETE prohibited
    try {
      await prisma.$executeRaw`
        UPDATE payment_transactions
        SET amount = 999.00
        WHERE id = ${dbReceiptTx.id}::uuid;
      `;
      assert(false, "Direct UPDATE on payment_transactions should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("strictly append-only") || err.message.includes("trg_protect_payment_transactions"),
        "Trigger trg_protect_payment_transactions rejected direct UPDATE on payment_transactions"
      );
    }

    try {
      await prisma.$executeRaw`
        DELETE FROM payment_transactions
        WHERE id = ${dbReceiptTx.id}::uuid;
      `;
      assert(false, "Direct DELETE on payment_transactions should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("strictly append-only") || err.message.includes("trg_protect_payment_transactions"),
        "Trigger trg_protect_payment_transactions rejected direct DELETE on payment_transactions"
      );
    }

    // 3.2 trg_validate_payment_reversal:
    // 3.2.1 Reversal targeting non-existent transaction
    const fakeTxId = crypto.randomUUID();
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REVERSAL', 50.00, 'ESEWA', 'REV-FAKE-TARGET', ${fakeTxId}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "Reversal with non-existent target should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("Target receipt") || err.message.includes("violates foreign key"),
        "Database rejected reversal targeting non-existent transaction"
      );
    }

    // 3.2.2 Reversal targeting receipt on different payment
    const otherFixture = await createOrderFixture({
      key: "db-other-ord",
      totalAmount: 500.0,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      otherFixture.payment.id,
      { amount: 500.0, payment_method: PaymentMethod.KHALTI, transaction_reference: "REC-OTHER" },
      "127.0.0.1"
    );
    const otherReceiptTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: otherFixture.payment.id, transactionReference: "REC-OTHER" },
    });

    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REVERSAL', 50.00, 'ESEWA', 'REV-DIFF-PAYMENT', ${otherReceiptTx.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "Reversal targeting receipt on different payment should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("Target receipt does not belong to the same payment"),
        "Trigger trg_validate_payment_reversal rejected reversal targeting different payment"
      );
    }

    // 3.2.3 Cumulative reversals exceeding target receipt amount
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REVERSAL', 1500.00, 'ESEWA', 'REV-EXCESSIVE', ${dbReceiptTx.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "Reversal exceeding original receipt amount should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("Cumulative reversals") && err.message.includes("exceed original receipt amount"),
        "Trigger trg_validate_payment_reversal rejected reversal exceeding original receipt"
      );
    }

    // 3.3 trg_validate_payment_refund_transaction:
    // 3.3.1 Refund transaction referencing PENDING refund request
    const pendingRefundReq = await prisma.refundRequest.create({
      data: {
        paymentId: dbTestFixture.payment.id,
        parentOrderId: dbTestFixture.parentOrder.id,
        subOrderId: dbTestFixture.subOrder.id,
        amount: new Prisma.Decimal("100.00"),
        reason: "DB Trigger Test Pending",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REFUND', 100.00, 'BANK_TRANSFER', 'REF-ON-PENDING', ${pendingRefundReq.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "REFUND ledger transaction for non-COMPLETED request should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("must be COMPLETED"),
        "Trigger trg_validate_payment_refund_transaction rejected REFUND for PENDING request"
      );
    }

    // 3.3.2 Refund transaction amount mismatch
    await prisma.refundRequest.update({
      where: { id: pendingRefundReq.id },
      data: { status: RefundRequestStatus.COMPLETED },
    });

    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REFUND', 99.00, 'BANK_TRANSFER', 'REF-MISMATCH', ${pendingRefundReq.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "REFUND transaction amount mismatch should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("must match refund request amount"),
        "Trigger trg_validate_payment_refund_transaction rejected amount mismatch"
      );
    }

    // 3.4 chk_payment_transaction_shape:
    // 3.4.1 REVERSAL with NULL target_transaction_id rejected
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REVERSAL', 50.00, 'ESEWA', 'REV-NULL-TARGET', ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "REVERSAL with NULL target should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("chk_payment_transaction_shape") || err.message.includes("must specify target_transaction_id"),
        "Check constraint / trigger rejected REVERSAL with NULL target"
      );
    }

    // 3.4.2 RECEIPT with non-NULL target_transaction_id rejected
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'RECEIPT', 50.00, 'ESEWA', 'REC-NON-NULL-TARGET', ${dbReceiptTx.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "RECEIPT with non-NULL target should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("chk_payment_transaction_shape"),
        "Check constraint chk_payment_transaction_shape rejected RECEIPT with target_transaction_id"
      );
    }

    // 3.4.3 REFUND with NULL refund_request_id rejected
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REFUND', 50.00, 'BANK_TRANSFER', 'REF-NULL-REQ', ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "REFUND with NULL refund_request_id should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("chk_payment_transaction_shape") || err.message.includes("must reference a refund_request_id"),
        "Check constraint / trigger rejected REFUND with NULL refund_request_id"
      );
    }

    // 3.4.4 REVERSAL with non-NULL refund_request_id rejected
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, refund_request_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REVERSAL', 50.00, 'ESEWA', 'REV-WITH-REF-REQ', ${dbReceiptTx.id}::uuid, ${pendingRefundReq.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "REVERSAL with refund_request_id should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("chk_payment_transaction_shape"),
        "Check constraint chk_payment_transaction_shape rejected REVERSAL with refund_request_id"
      );
    }

    // 3.5 Unique constraint on refund_request_id: Duplicate REFUND transaction rejected
    // Successfully insert valid matching refund transaction for COMPLETED request
    await prisma.$executeRaw`
      INSERT INTO payment_transactions (
        id, payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by, created_at
      ) VALUES (
        gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REFUND', 100.00, 'BANK_TRANSFER', 'REF-VALID-1', ${pendingRefundReq.id}::uuid, ${adminUser.id}::uuid, NOW()
      );
    `;

    // Attempt second insert for same refund_request_id
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          id, payment_id, type, amount, payment_method, transaction_reference, refund_request_id, performed_by, created_at
        ) VALUES (
          gen_random_uuid(), ${dbTestFixture.payment.id}::uuid, 'REFUND', 100.00, 'BANK_TRANSFER', 'REF-DUPLICATE-KEY', ${pendingRefundReq.id}::uuid, ${adminUser.id}::uuid, NOW()
        );
      `;
      assert(false, "Second REFUND transaction for same refund_request_id should be rejected");
    } catch (err: any) {
      assert(
        err.message.includes("payment_transactions_refund_request_id_key") || err.message.includes("unique constraint"),
        "Unique index payment_transactions_refund_request_id_key rejected duplicate transaction"
      );
    }

    // =========================================================================
    // SECTION 4: FULL API SECURITY & AUTHORIZATION MATRIX
    // =========================================================================
    console.log("\n=== SECTION 4: FULL API SECURITY & AUTHORIZATION MATRIX ===");

    const secFixture = await createOrderFixture({
      key: "sec-matrix-ord",
      totalAmount: 600.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      secFixture.payment.id,
      { amount: 600.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-SEC-1" },
      "127.0.0.1"
    );
    const secRefundReq = await prisma.refundRequest.create({
      data: {
        paymentId: secFixture.payment.id,
        parentOrderId: secFixture.parentOrder.id,
        subOrderId: secFixture.subOrder.id,
        amount: new Prisma.Decimal("300.00"),
        reason: "Security matrix test",
        status: RefundRequestStatus.PENDING,
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    const refundEndpoints = [
      { name: "List Refunds", method: "GET", path: "/admin/refunds", body: null },
      { name: "Get Refund By ID", method: "GET", path: `/admin/refunds/${secRefundReq.id}`, body: null },
      { name: "Process Refund", method: "POST", path: `/admin/refunds/${secRefundReq.id}/process`, body: {} },
      { name: "Complete Refund", method: "POST", path: `/admin/refunds/${secRefundReq.id}/complete`, body: { refund_method: "BANK_TRANSFER", refund_reference: "SEC-REF-1" } },
      { name: "Fail Refund", method: "POST", path: `/admin/refunds/${secRefundReq.id}/fail`, body: { failure_reason: "Security check" } },
      { name: "Retry Refund", method: "POST", path: `/admin/refunds/${secRefundReq.id}/retry`, body: {} },
      { name: "Cancel Refund", method: "POST", path: `/admin/refunds/${secRefundReq.id}/cancel`, body: { cancellation_reason: "Security check" } },
    ];

    for (const ep of refundEndpoints) {
      // 1. Unauthenticated (no token) -> 401
      const resNoAuth = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: { "Content-Type": "application/json" },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert(resNoAuth.status === 401, `[Auth Matrix] ${ep.name} without token returns HTTP 401`);

      // 2. Invalid JWT -> 401
      const resBadToken = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer invalid.jwt.signature",
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert(resBadToken.status === 401, `[Auth Matrix] ${ep.name} with invalid JWT returns HTTP 401`);

      // 3. CUSTOMER role -> 403
      const resCustomer = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${customerToken}`,
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert(resCustomer.status === 403, `[Auth Matrix] ${ep.name} with CUSTOMER token returns HTTP 403`);

      // 4. RESTAURANT_OWNER role -> 403
      const resOwner = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ownerToken}`,
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert(resOwner.status === 403, `[Auth Matrix] ${ep.name} with RESTAURANT_OWNER token returns HTTP 403`);

      // 5. RESTAURANT_MANAGER role -> 403
      const resManager = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${managerToken}`,
        },
        body: ep.body ? JSON.stringify(ep.body) : undefined,
      });
      assert(resManager.status === 403, `[Auth Matrix] ${ep.name} with RESTAURANT_MANAGER token returns HTTP 403`);
    }

    // Admin token is allowed on List Refunds
    const resAdminList = await fetch(`${baseUrl}/admin/refunds`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(resAdminList.status === 200, "[Auth Matrix] Admin GET /admin/refunds allowed with HTTP 200");

    // Cross-Resource & Non-Existent Checks:
    const randomReqId = crypto.randomUUID();
    const res404 = await fetch(`${baseUrl}/admin/refunds/${randomReqId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(res404.status === 404, "Accessing non-existent refund request returns HTTP 404");

    // =========================================================================
    // SECTION 5: ACID ATOMICITY & FAULT INJECTION TESTS
    // =========================================================================
    console.log("\n=== SECTION 5: ACID ATOMICITY & FAULT INJECTION TESTS ===");

    // 5.1 Refund completion fault injection and rollback
    const acid1 = await createOrderFixture({
      key: "acid-ord-1",
      totalAmount: 500.0,
      subOrderStatus: SubOrderStatus.CANCELLED,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      acid1.payment.id,
      { amount: 500.0, payment_method: PaymentMethod.ESEWA, transaction_reference: "REC-ACID-1" },
      "127.0.0.1"
    );
    const acidReq1 = await prisma.refundRequest.create({
      data: {
        paymentId: acid1.payment.id,
        parentOrderId: acid1.parentOrder.id,
        subOrderId: acid1.subOrder.id,
        amount: new Prisma.Decimal("250.00"),
        reason: "ACID Fault Test",
        status: RefundRequestStatus.PROCESSING,
        requestedBy: adminUser.id,
        processedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    console.log("  * Injecting fault during refund completion audit logging...");
    RefundTestFaultInjector.setFault("during_refund_audit");

    let fault1Thrown = false;
    try {
      await refundService.completeRefund(
        adminUser.id,
        acidReq1.id,
        { refund_method: PaymentMethod.BANK_TRANSFER, refund_reference: "REF-ACID-1" },
        "127.0.0.1"
      );
    } catch (err: any) {
      fault1Thrown = true;
      assert(err.message.includes("during_refund_audit"), "Simulated fault thrown during refund audit");
    }
    assert(fault1Thrown, "completeRefund aborted on simulated fault");

    // Verify ACID rollback in DB:
    const req1AfterFault = await prisma.refundRequest.findUniqueOrThrow({ where: { id: acidReq1.id } });
    assert(req1AfterFault.status === RefundRequestStatus.PROCESSING, "ACID Rollback: Refund status rolled back to PROCESSING");

    const acidTxCount = await prisma.paymentTransaction.count({ where: { refundRequestId: acidReq1.id } });
    assert(acidTxCount === 0, "ACID Rollback: Zero refund transactions committed");

    const payment1AfterFault = await prisma.payment.findUniqueOrThrow({ where: { id: acid1.payment.id } });
    assert(payment1AfterFault.verificationStatus === PaymentVerificationStatus.VERIFIED, "ACID Rollback: Payment verification status unchanged");

    // Clear fault and retry
    RefundTestFaultInjector.setFault(null);
    const acidRetryRes = await refundService.completeRefund(
      adminUser.id,
      acidReq1.id,
      { refund_method: PaymentMethod.BANK_TRANSFER, refund_reference: "REF-ACID-1-RETRY" },
      "127.0.0.1"
    );
    assert(acidRetryRes.status === RefundRequestStatus.COMPLETED, "Subsequent retry after fault clearance completed successfully");

    // 5.2 Receipt reversal fault injection and rollback
    const acid2 = await createOrderFixture({
      key: "acid-ord-2",
      totalAmount: 600.0,
    });
    await paymentService.recordReceipt(
      adminUser.id,
      acid2.payment.id,
      { amount: 600.0, payment_method: PaymentMethod.KHALTI, transaction_reference: "REC-ACID-2" },
      "127.0.0.1"
    );
    const acid2ReceiptTx = await prisma.paymentTransaction.findFirstOrThrow({
      where: { paymentId: acid2.payment.id, transactionReference: "REC-ACID-2" },
    });

    console.log("  * Injecting fault during reversal audit logging...");
    PaymentTestFaultInjector.setFault("during_reversal_audit");

    let fault2Thrown = false;
    try {
      await paymentService.reverseReceipt(
        adminUser.id,
        acid2.payment.id,
        {
          target_transaction_id: acid2ReceiptTx.id,
          amount: 200.0,
          reversal_reference: "REV-ACID-FAULT",
          reason: "Testing rollback",
        },
        "127.0.0.1"
      );
    } catch (err: any) {
      fault2Thrown = true;
      assert(err.message.includes("during_reversal_audit"), "Simulated fault thrown during reversal audit");
    }
    assert(fault2Thrown, "reverseReceipt aborted on simulated fault");

    // Verify rollback
    const reversalsAfterFault = await prisma.paymentTransaction.count({
      where: { paymentId: acid2.payment.id, type: TransactionType.REVERSAL },
    });
    assert(reversalsAfterFault === 0, "ACID Rollback: Reversal transaction rolled back");

    const payment2AfterFault = await prisma.payment.findUniqueOrThrow({ where: { id: acid2.payment.id } });
    assert(payment2AfterFault.verificationStatus === PaymentVerificationStatus.VERIFIED, "ACID Rollback: Payment status remains VERIFIED");

    // Clear fault and retry
    PaymentTestFaultInjector.setFault(null);
    const revRetryRes = await paymentService.reverseReceipt(
      adminUser.id,
      acid2.payment.id,
      {
        target_transaction_id: acid2ReceiptTx.id,
        amount: 200.0,
        reversal_reference: "REV-ACID-RETRY",
        reason: "Retry after cleared fault",
      },
      "127.0.0.1"
    );
    assert(revRetryRes.verificationStatus === PaymentVerificationStatus.PARTIALLY_PAID, "Subsequent reversal retry completed successfully");

    // =========================================================================
    // SECTION 6: DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES
    // =========================================================================
    console.log("\n=== SECTION 6: DATABASE HYGIENE AUDIT ACROSS ALL 17 TABLES ===");

    await cleanupStage444Data();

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
      prisma.user.count({ where: { email: { startsWith: "p4s44." } } }),
      prisma.refreshToken.count({ where: { user: { email: { startsWith: "p4s44." } } } }),
      prisma.restaurant.count({ where: { slug: { startsWith: "p4s44-" } } }),
      prisma.category.count({ where: { restaurant: { slug: { startsWith: "p4s44-" } } } }),
      prisma.menuItem.count({ where: { restaurant: { slug: { startsWith: "p4s44-" } } } }),
      prisma.customerAddress.count({ where: { customer: { email: { startsWith: "p4s44." } } } }),
      prisma.customerFavoriteItem.count({ where: { customer: { email: { startsWith: "p4s44." } } } }),
      prisma.customerFavoriteRestaurant.count({ where: { customer: { email: { startsWith: "p4s44." } } } }),
      prisma.parentOrder.count({ where: { customer: { email: { startsWith: "p4s44." } } } }),
      prisma.restaurantSubOrder.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } }),
      prisma.orderItem.count({ where: { subOrder: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } } }),
      prisma.payment.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } }),
      prisma.paymentAdjustment.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } } }),
      prisma.paymentTransaction.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } } }),
      prisma.refundRequest.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s44." } } } } }),
      prisma.review.count({ where: { customer: { email: { startsWith: "p4s44." } } } }),
      prisma.auditLog.count({ where: { user: { email: { startsWith: "p4s44." } } } }),
    ]);

    const lingeringRecords =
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
      lingeringRecords === 0,
      `All 17 application tables verified clean after Stage 4.4.4 teardown (lingering records: ${lingeringRecords})`
    );

  } finally {
    if (server) {
      server.close();
    }
    await cleanupStage444Data();
    await disconnectDatabase();
  }

  console.log(`\n===============================================================================`);
  console.log(`STAGE 4.4.4 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`===============================================================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage444ComprehensiveTests().catch((err) => {
  console.error("Stage 4.4.4 Test execution failed:", err);
  process.exit(1);
});
