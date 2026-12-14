import http from "node:http";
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

let server: http.Server;
let baseUrl: string;

const TEST_IDENTIFIERS = {
  customerEmail: "p4s43.customer@foodbare.test",
  customerPhone: "+9779878888881",
  adminEmail: "p4s43.admin@foodbare.test",
  adminPhone: "+9779878888882",
  ownerEmail: "p4s43.owner@foodbare.test",
  ownerPhone: "+9779878888883",
  managerEmail: "p4s43.manager@foodbare.test",
  managerPhone: "+9779878888884",
  restoSlug: "p4s43-resto",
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

async function cleanupStage443Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.4.3 test entities...");
  try {
    // 1. Audit logs
    await prisma.auditLog.deleteMany({
      where: {
        user: { email: { startsWith: "p4s43." } },
      },
    });

    // 2. PaymentTransactions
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
        WHERE u.email LIKE 'p4s43.%'
      ) OR performed_by IN (
        SELECT id FROM users WHERE email LIKE 'p4s43.%'
      );
    `;
    await prisma.$executeRawUnsafe(`ALTER TABLE "payment_transactions" ENABLE TRIGGER trg_protect_payment_transactions;`);

    // 3. RefundRequests
    await prisma.refundRequest.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s43." } },
        },
      },
    });

    // 4. PaymentAdjustments
    await prisma.paymentAdjustment.deleteMany({
      where: {
        payment: {
          parentOrder: {
            customer: { email: { startsWith: "p4s43." } },
          },
        },
      },
    });

    // 5. Payments
    await prisma.payment.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s43." } },
        },
      },
    });

    // 6. OrderItems
    await prisma.orderItem.deleteMany({
      where: {
        subOrder: {
          parentOrder: {
            customer: { email: { startsWith: "p4s43." } },
          },
        },
      },
    });

    // 7. SubOrders
    await prisma.restaurantSubOrder.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4s43." } },
        },
      },
    });

    // 8. ParentOrders
    await prisma.parentOrder.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s43." } },
      },
    });

    // 9. CustomerAddresses
    await prisma.customerAddress.deleteMany({
      where: {
        customer: { email: { startsWith: "p4s43." } },
      },
    });

    // 10. MenuItems
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s43-" } },
      },
    });

    // 11. Categories
    await prisma.category.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4s43-" } },
      },
    });

    // 12. RefreshTokens
    await prisma.refreshToken.deleteMany({
      where: {
        user: { email: { startsWith: "p4s43." } },
      },
    });

    // 13. Users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4s43." },
      },
    });

    // 14. Restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: { startsWith: "p4s43-" },
      },
    });

    console.log("✅ Stage 4.4.3 Database cleanup completed.");
  } catch (err) {
    console.error("Cleanup error:", err);
  }
}

async function runStage443Tests() {
  console.log("\n=======================================================");
  console.log("  FOODBARE STAGE 4.4.3: ADMIN REFUND CONTROLLER & ROUTES");
  console.log("=======================================================\n");

  try {
    await cleanupStage443Data();

    // Start ephemeral test server
    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (typeof addr === "object" && addr !== null) {
          baseUrl = `http://127.0.0.1:${addr.port}/api/v1`;
        }
        resolve();
      });
    });

    console.log(`🚀 Test server started at ${baseUrl}`);

    // -----------------------------------------------------------------
    // 0. FIXTURE SETUP
    // -----------------------------------------------------------------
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
        name: "Stage 4.4.3 Restaurant",
        slug: TEST_IDENTIFIERS.restoSlug,
        phone: "+97714888888",
        email: "p4s43-resto@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel, Kathmandu",
        latitude: 27.7172,
        longitude: 85.3123,
        maxDeliveryRadiusKm: 10.0,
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
        addressLine: "Lazimpat, Kathmandu",
        district: "Kathmandu",
        latitude: 27.715,
        longitude: 85.312,
        isDefault: true,
      },
    });

    const adminToken = signAccessToken({ userId: adminUser.id, email: adminUser.email, role: adminUser.role });
    const customerToken = signAccessToken({ userId: customerUser.id, email: customerUser.email, role: customerUser.role });
    const ownerToken = signAccessToken({ userId: ownerUser.id, email: ownerUser.email, role: ownerUser.role, restaurantId: resto.id });
    const managerToken = signAccessToken({ userId: managerUser.id, email: managerUser.email, role: managerUser.role, restaurantId: resto.id });

    assert(Boolean(adminToken && customerToken && ownerToken && managerToken), "All user tokens generated successfully");

    // Helper to create an order fixture with payment and sub-order
    async function createOrderFixture(idempotencyKey: string, totalAmount: number) {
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
          amount: new Prisma.Decimal(totalAmount.toFixed(2)),
          paymentMethod: PaymentMethod.ESEWA,
          transactionReference: `TXN-REC-${idempotencyKey}`,
          performedBy: adminUser.id,
        },
      });

      const refundReq = await prisma.refundRequest.create({
        data: {
          paymentId: payment.id,
          parentOrderId: parentOrder.id,
          subOrderId: subOrder.id,
          amount: new Prisma.Decimal(totalAmount.toFixed(2)),
          reason: `Order ${idempotencyKey} cancelled by kitchen`,
          status: RefundRequestStatus.PENDING,
          requestedBy: customerUser.id,
          refundMethod: PaymentMethod.ESEWA,
        },
      });

      return { parentOrder, subOrder, payment, refundReq };
    }

    // -----------------------------------------------------------------
    // 1. AUTHORIZATION & ROLE ACCESS CONTROL TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 1. AUTHORIZATION & ROLE ACCESS CONTROL TESTS ===");

    const fixtureA = await createOrderFixture("auth-ord-1", 560.0);
    const refundAId = fixtureA.refundReq.id;

    // Unauthenticated requests receive HTTP 401
    const unauthGetRes = await fetch(`${baseUrl}/admin/refunds`);
    assert(unauthGetRes.status === 401, "GET /admin/refunds without token returns HTTP 401");

    const unauthDetailRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}`);
    assert(unauthDetailRes.status === 401, "GET /admin/refunds/:id without token returns HTTP 401");

    const unauthProcessRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/process`, { method: "POST" });
    assert(unauthProcessRes.status === 401, "POST /admin/refunds/:id/process without token returns HTTP 401");

    const unauthCompleteRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, { method: "POST" });
    assert(unauthCompleteRes.status === 401, "POST /admin/refunds/:id/complete without token returns HTTP 401");

    // CUSTOMER receives HTTP 403 across endpoints
    const custGetRes = await fetch(`${baseUrl}/admin/refunds`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert(custGetRes.status === 403, "Customer GET /admin/refunds returns HTTP 403");

    const custDetailRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}`, {
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert(custDetailRes.status === 403, "Customer GET /admin/refunds/:id returns HTTP 403");

    const custProcessRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${customerToken}` },
    });
    assert(custProcessRes.status === 403, "Customer POST /admin/refunds/:id/process returns HTTP 403");

    // RESTAURANT_OWNER receives HTTP 403
    const ownerGetRes = await fetch(`${baseUrl}/admin/refunds`, {
      headers: { Authorization: `Bearer ${ownerToken}` },
    });
    assert(ownerGetRes.status === 403, "Restaurant Owner GET /admin/refunds returns HTTP 403");

    const ownerCompleteRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ownerToken}` },
      body: JSON.stringify({
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-OWNER-FORBIDDEN",
      }),
    });
    assert(ownerCompleteRes.status === 403, "Restaurant Owner POST /admin/refunds/:id/complete returns HTTP 403");

    // RESTAURANT_MANAGER receives HTTP 403
    const mgrFailRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/fail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${managerToken}` },
      body: JSON.stringify({ failure_reason: "Manager forbidden" }),
    });
    assert(mgrFailRes.status === 403, "Restaurant Manager POST /admin/refunds/:id/fail returns HTTP 403");

    // ADMIN receives HTTP 200 on authorized endpoints
    const adminGetRes = await fetch(`${baseUrl}/admin/refunds`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(adminGetRes.status === 200, "Admin GET /admin/refunds returns HTTP 200");

    // -----------------------------------------------------------------
    // 2. PARAMETER & PAYLOAD VALIDATION TESTS (HTTP 400)
    // -----------------------------------------------------------------
    console.log("\n=== 2. PARAMETER & PAYLOAD VALIDATION TESTS ===");

    // Invalid UUID parameter returns HTTP 400
    const badParamRes = await fetch(`${baseUrl}/admin/refunds/not-a-valid-uuid`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(badParamRes.status === 400, "GET /admin/refunds/not-a-valid-uuid rejected with HTTP 400");

    const badParamProcessRes = await fetch(`${baseUrl}/admin/refunds/not-a-valid-uuid/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(badParamProcessRes.status === 400, "POST /admin/refunds/not-a-valid-uuid/process rejected with HTTP 400");

    // Invalid body on completeRefund
    const badMethodCompleteRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        refund_method: "BITCOIN", // unsupported
        refund_reference: "REF-INVALID-METHOD",
      }),
    });
    assert(badMethodCompleteRes.status === 400, "Invalid refund_method enum rejected with HTTP 400");

    const missingRefCompleteRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "   ", // empty string
      }),
    });
    assert(missingRefCompleteRes.status === 400, "Empty refund_reference rejected with HTTP 400");

    // Invalid body on failRefund
    const missingReasonFailRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/fail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        failure_reason: "",
      }),
    });
    assert(missingReasonFailRes.status === 400, "Empty failure_reason rejected with HTTP 400");

    // Invalid body on cancelRefund
    const missingReasonCancelRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        cancellation_reason: "",
      }),
    });
    assert(missingReasonCancelRes.status === 400, "Empty cancellation_reason rejected with HTTP 400");

    // -----------------------------------------------------------------
    // 3. RESOURCE NOT FOUND TESTS (HTTP 404)
    // -----------------------------------------------------------------
    console.log("\n=== 3. RESOURCE NOT FOUND TESTS ===");

    const nonExistentUuid = "00000000-0000-0000-0000-000000000000";

    const notFoundGet = await fetch(`${baseUrl}/admin/refunds/${nonExistentUuid}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(notFoundGet.status === 404, "GET /admin/refunds/:nonExistentId returns HTTP 404");

    const notFoundProcess = await fetch(`${baseUrl}/admin/refunds/${nonExistentUuid}/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(notFoundProcess.status === 404, "POST /admin/refunds/:nonExistentId/process returns HTTP 404");

    // -----------------------------------------------------------------
    // 4. COMPLETE LIFECYCLE OVER HTTP (PENDING -> PROCESSING -> COMPLETED)
    // -----------------------------------------------------------------
    console.log("\n=== 4. COMPLETE LIFECYCLE OVER HTTP ===");

    // Step 1: GET refund detail
    const detailRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(detailRes.status === 200, "GET /admin/refunds/:id returns HTTP 200");
    const detailData = (await detailRes.json()).data.refund;
    assert(detailData.status === RefundRequestStatus.PENDING, "Initial refund status is PENDING");
    assert(detailData.payment?.baseExpectedAmount === 560.0, "Detail includes payment baseExpectedAmount");
    assert(detailData.parentOrder?.id === fixtureA.parentOrder.id, "Detail includes parentOrder context");

    // Step 2: Attempting to complete directly from PENDING returns HTTP 422
    const completePremature = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-PREMATURE",
      }),
    });
    assert(completePremature.status === 422, "Completing PENDING refund without processing rejected with HTTP 422");
    assert((await completePremature.json()).error.code === "INVALID_STATUS_TRANSITION", "Error code is INVALID_STATUS_TRANSITION");

    // Step 3: Process refund (POST /:id/process)
    const processRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(processRes.status === 200, "POST /admin/refunds/:id/process returns HTTP 200");
    const processData = (await processRes.json()).data.refund;
    assert(processData.status === RefundRequestStatus.PROCESSING, "Refund status transitioned to PROCESSING");
    assert(processData.processedBy === adminUser.id, "ProcessedBy matches authenticated admin");

    // Step 4: Duplicate process call rejected with HTTP 422
    const dupProcessRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(dupProcessRes.status === 422, "Duplicate process call rejected with HTTP 422");

    // Step 5: Complete refund (POST /:id/complete)
    const completeRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-HTTP-SUCCESS-1",
        notes: "Processed via eSewa Portal",
      }),
    });
    assert(completeRes.status === 200, "POST /admin/refunds/:id/complete returns HTTP 200");
    const completeData = (await completeRes.json()).data.refund;
    assert(completeData.status === RefundRequestStatus.COMPLETED, "Refund status transitioned to COMPLETED");
    assert(completeData.refundReference === "REF-HTTP-SUCCESS-1", "Refund reference stored correctly");
    assert(completeData.transaction !== null && completeData.transaction.type === TransactionType.REFUND, "Detail response includes REFUND payment transaction");
    assert(completeData.payment?.verificationStatus === PaymentVerificationStatus.REFUNDED, "Payment status updated to REFUNDED");
    assert(completeData.parentOrder?.parentOrderStatus === ParentOrderStatus.CANCELLED_REFUNDED, "Parent order synchronized to CANCELLED_REFUNDED");

    // Step 6: Completing already completed refund rejected with HTTP 422
    const completeAgainRes = await fetch(`${baseUrl}/admin/refunds/${refundAId}/complete`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        refund_method: PaymentMethod.ESEWA,
        refund_reference: "REF-HTTP-DUP",
      }),
    });
    assert(completeAgainRes.status === 422, "Completing an already COMPLETED refund rejected with HTTP 422");
    assert((await completeAgainRes.json()).error.code === "REFUND_ALREADY_COMPLETED", "Error code is REFUND_ALREADY_COMPLETED");

    // -----------------------------------------------------------------
    // 5. FAIL, RETRY & ARCHIVAL CANCELLATION OVER HTTP
    // -----------------------------------------------------------------
    console.log("\n=== 5. FAIL, RETRY & ARCHIVAL CANCELLATION OVER HTTP ===");

    const fixtureB = await createOrderFixture("auth-ord-2", 560.0);
    const refundBId = fixtureB.refundReq.id;

    // Process refund B
    await fetch(`${baseUrl}/admin/refunds/${refundBId}/process`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    // Fail refund B (POST /:id/fail)
    const failRes = await fetch(`${baseUrl}/admin/refunds/${refundBId}/fail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        failure_reason: "Customer eSewa wallet limit exceeded",
      }),
    });
    assert(failRes.status === 200, "POST /admin/refunds/:id/fail returns HTTP 200");
    const failData = (await failRes.json()).data.refund;
    assert(failData.status === RefundRequestStatus.FAILED, "Refund status transitioned to FAILED");
    assert(failData.failureReason === "Customer eSewa wallet limit exceeded", "Failure reason recorded on refund");

    // Retry refund B (POST /:id/retry)
    const retryRes = await fetch(`${baseUrl}/admin/refunds/${refundBId}/retry`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(retryRes.status === 200, "POST /admin/refunds/:id/retry returns HTTP 200");
    const retryData = (await retryRes.json()).data.refund;
    assert(retryData.status === RefundRequestStatus.PROCESSING, "Retried refund transitioned back to PROCESSING");
    assert(retryData.failureReason === null, "Failure reason cleared on retry");

    // Fail refund B second time
    await fetch(`${baseUrl}/admin/refunds/${refundBId}/fail`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        failure_reason: "Customer requested alternative settlement",
      }),
    });

    // Cancel refund B (POST /:id/cancel)
    const cancelRes = await fetch(`${baseUrl}/admin/refunds/${refundBId}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        cancellation_reason: "Customer accepted store coupon voucher",
      }),
    });
    assert(cancelRes.status === 200, "POST /admin/refunds/:id/cancel returns HTTP 200");
    const cancelData = (await cancelRes.json()).data.refund;
    assert(cancelData.status === RefundRequestStatus.FAILED, "Status remains FAILED preserving DB enum");
    assert(cancelData.failureReason?.includes("CANCELLED: Customer accepted store coupon voucher"), "Cancellation reason archived in failureReason");

    // Retrying a cancelled refund rejected with HTTP 422
    const retryCancelledRes = await fetch(`${baseUrl}/admin/refunds/${refundBId}/retry`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(retryCancelledRes.status === 422, "Retrying a cancelled refund rejected with HTTP 422");
    assert((await retryCancelledRes.json()).error.code === "REFUND_ALREADY_CANCELLED", "Error code is REFUND_ALREADY_CANCELLED");

    // Cancelling an already cancelled refund rejected with HTTP 422
    const cancelAgainRes = await fetch(`${baseUrl}/admin/refunds/${refundBId}/cancel`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        cancellation_reason: "Duplicate cancel",
      }),
    });
    assert(cancelAgainRes.status === 422, "Cancelling an already cancelled refund rejected with HTTP 422");

    // -----------------------------------------------------------------
    // 6. PAGINATION AND STATUS FILTERS OVER HTTP
    // -----------------------------------------------------------------
    console.log("\n=== 6. PAGINATION AND STATUS FILTERS OVER HTTP ===");

    // Filter by status = COMPLETED
    const filterCompletedRes = await fetch(`${baseUrl}/admin/refunds?status=COMPLETED`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(filterCompletedRes.status === 200, "GET /admin/refunds?status=COMPLETED returns HTTP 200");
    const filterCompletedData = (await filterCompletedRes.json()).data;
    assert(
      filterCompletedData.refunds.every((r: any) => r.status === RefundRequestStatus.COMPLETED),
      "All filtered refunds have status COMPLETED"
    );

    // Filter by status = FAILED
    const filterFailedRes = await fetch(`${baseUrl}/admin/refunds?status=FAILED`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(filterFailedRes.status === 200, "GET /admin/refunds?status=FAILED returns HTTP 200");
    const filterFailedData = (await filterFailedRes.json()).data;
    assert(
      filterFailedData.refunds.every((r: any) => r.status === RefundRequestStatus.FAILED),
      "All filtered refunds have status FAILED"
    );

    // Pagination query
    const paginationRes = await fetch(`${baseUrl}/admin/refunds?page=1&limit=1`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(paginationRes.status === 200, "GET /admin/refunds?page=1&limit=1 returns HTTP 200");
    const paginationData = (await paginationRes.json()).data;
    assert(paginationData.pagination.page === 1, "Pagination metadata has page = 1");
    assert(paginationData.pagination.limit === 1, "Pagination metadata has limit = 1");
    assert(paginationData.refunds.length <= 1, "Returned refunds count matches page limit");

    // -----------------------------------------------------------------
    // 7. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES
    // -----------------------------------------------------------------
    console.log("\n=== 7. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES ===");
    await cleanupStage443Data();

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
      prisma.user.count({ where: { email: { startsWith: "p4s43." } } }),
      prisma.refreshToken.count({ where: { user: { email: { startsWith: "p4s43." } } } }),
      prisma.restaurant.count({ where: { slug: { startsWith: "p4s43-" } } }),
      prisma.category.count({ where: { restaurant: { slug: { startsWith: "p4s43-" } } } }),
      prisma.menuItem.count({ where: { restaurant: { slug: { startsWith: "p4s43-" } } } }),
      prisma.customerAddress.count({ where: { customer: { email: { startsWith: "p4s43." } } } }),
      prisma.customerFavoriteItem.count({ where: { customer: { email: { startsWith: "p4s43." } } } }),
      prisma.customerFavoriteRestaurant.count({ where: { customer: { email: { startsWith: "p4s43." } } } }),
      prisma.parentOrder.count({ where: { customer: { email: { startsWith: "p4s43." } } } }),
      prisma.restaurantSubOrder.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s43." } } } } }),
      prisma.orderItem.count({ where: { subOrder: { restaurant: { slug: { startsWith: "p4s43-" } } } } }),
      prisma.payment.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s43." } } } } }),
      prisma.paymentAdjustment.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s43." } } } } } }),
      prisma.paymentTransaction.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4s43." } } } } } }),
      prisma.refundRequest.count({ where: { parentOrder: { customer: { email: { startsWith: "p4s43." } } } } }),
      prisma.review.count({ where: { customer: { email: { startsWith: "p4s43." } } } }),
      prisma.auditLog.count({ where: { user: { email: { startsWith: "p4s43." } } } }),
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
    if (server) {
      server.close();
    }
    await cleanupStage443Data();
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`STAGE 4.4.3 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage443Tests().catch((err) => {
  console.error("Stage 4.4.3 Test execution failed:", err);
  process.exit(1);
});

