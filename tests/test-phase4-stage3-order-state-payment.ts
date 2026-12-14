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
import { PaymentTestFaultInjector } from "../src/modules/payment/payment.service.js";
import { deriveParentOrderStatus } from "../src/modules/order/order.state.js";

let server: http.Server;
let baseUrl: string;

const TEST_IDENTIFIERS = {
  customerAEmail: "p4stage3.customer.a@foodbare.test",
  customerAPhone: "+9779871111111",
  customerBEmail: "p4stage3.customer.b@foodbare.test",
  customerBPhone: "+9779872222222",
  adminEmail: "p4stage3.admin@foodbare.test",
  adminPhone: "+9779873333333",
  resto1OwnerEmail: "p4stage3.owner1@foodbare.test",
  resto1OwnerPhone: "+9779874444444",
  resto2OwnerEmail: "p4stage3.owner2@foodbare.test",
  resto2OwnerPhone: "+9779875555555",
  resto1Slug: "p4stage3-resto-1",
  resto2Slug: "p4stage3-resto-2",
};

async function cleanupStage43Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.3 test entities...");
  try {
    // 1. Audit logs
    await prisma.auditLog.deleteMany({
      where: {
        user: { email: { startsWith: "p4stage3." } },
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
        WHERE u.email LIKE 'p4stage3.%'
      ) OR performed_by IN (
        SELECT id FROM users WHERE email LIKE 'p4stage3.%'
      );
    `;
    await prisma.$executeRawUnsafe(`ALTER TABLE "payment_transactions" ENABLE TRIGGER trg_protect_payment_transactions;`);

    // 3. RefundRequests
    await prisma.refundRequest.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4stage3." } },
        },
      },
    });

    // 4. PaymentAdjustments
    await prisma.paymentAdjustment.deleteMany({
      where: {
        payment: {
          parentOrder: {
            customer: { email: { startsWith: "p4stage3." } },
          },
        },
      },
    });

    // 5. Payments
    await prisma.payment.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4stage3." } },
        },
      },
    });

    // 6. OrderItems
    await prisma.orderItem.deleteMany({
      where: {
        subOrder: {
          parentOrder: {
            customer: { email: { startsWith: "p4stage3." } },
          },
        },
      },
    });

    // 7. SubOrders
    await prisma.restaurantSubOrder.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4stage3." } },
        },
      },
    });

    // 8. ParentOrders
    await prisma.parentOrder.deleteMany({
      where: {
        customer: { email: { startsWith: "p4stage3." } },
      },
    });

    // 9. CustomerAddresses
    await prisma.customerAddress.deleteMany({
      where: {
        customer: { email: { startsWith: "p4stage3." } },
      },
    });

    // 10. MenuItems
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4stage3-" } },
      },
    });

    // 11. Categories
    await prisma.category.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4stage3-" } },
      },
    });

    // 12. RefreshTokens
    await prisma.refreshToken.deleteMany({
      where: {
        user: { email: { startsWith: "p4stage3." } },
      },
    });

    // 13. Users (Owners and Managers first)
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4stage3." },
        restaurantId: { not: null },
      },
    });

    // 14. Restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: { startsWith: "p4stage3-" },
      },
    });

    // 15. Remaining Users (Admin, Customers)
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4stage3." },
      },
    });

    console.log("✅ Stage 4.3 Database cleanup completed.");
  } catch (err) {
    console.error("Cleanup error:", err);
  }
}

async function runStage43Tests() {
  console.log("\n=======================================================");
  console.log("  FOODBARE STAGE 4.3: ORDER STATE MACHINE & PAYMENT VERIFICATION");
  console.log("=======================================================\n");

  await cleanupStage43Data();

  // Start test server
  await new Promise<void>((resolve) => {
    server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as any;
      baseUrl = `http://127.0.0.1:${address.port}/api/v1`;
      console.log(`🚀 Test server started at ${baseUrl}`);
      resolve();
    });
  });

  let passedCount = 0;
  let failedCount = 0;

  function assert(condition: boolean, message: string) {
    if (condition) {
      console.log(`  ✅ [PASS] ${message}`);
      passedCount++;
    } else {
      console.error(`  ❌ [FAIL] ${message}`);
      failedCount++;
      throw new Error(`Assertion failed: ${message}`);
    }
  }

  try {
    // -----------------------------------------------------------------
    // SETUP: Create Admin, Customers, Restaurants, Categories, Items, Address
    // -----------------------------------------------------------------
    console.log("\n=== 0. FIXTURE SETUP ===");
    const passwordHash = await hashPassword("TestPass123!@#");

    // Admin
    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash,
        role: UserRole.ADMIN,
      },
    });
    const adminToken = signAccessToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Customer A & Customer B
    const customerA = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerAEmail,
        phone: TEST_IDENTIFIERS.customerAPhone,
        passwordHash,
        role: UserRole.CUSTOMER,
      },
    });
    const customerAToken = signAccessToken({
      userId: customerA.id,
      email: customerA.email,
      role: customerA.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    const customerB = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerBEmail,
        phone: TEST_IDENTIFIERS.customerBPhone,
        passwordHash,
        role: UserRole.CUSTOMER,
      },
    });
    const customerBToken = signAccessToken({
      userId: customerB.id,
      email: customerB.email,
      role: customerB.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Restaurant 1 & Restaurant 2
    const resto1 = await prisma.restaurant.create({
      data: {
        name: "Stage 4.3 Pizzeria",
        slug: TEST_IDENTIFIERS.resto1Slug,
        phone: "+97714111111",
        email: "p4stage3-resto1@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel, Kathmandu",
        latitude: 27.7172,
        longitude: 85.3123,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 60.0,
        isActive: true,
      },
    });

    const resto2 = await prisma.restaurant.create({
      data: {
        name: "Stage 4.3 Burger Bar",
        slug: TEST_IDENTIFIERS.resto2Slug,
        phone: "+97714222222",
        email: "p4stage3-resto2@foodbare.test",
        district: "Kathmandu",
        addressLine: "Jhamsikhel, Lalitpur",
        latitude: 27.685,
        longitude: 85.315,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 80.0,
        isActive: true,
      },
    });

    // Owners for Resto 1 & Resto 2
    const owner1 = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.resto1OwnerEmail,
        phone: TEST_IDENTIFIERS.resto1OwnerPhone,
        passwordHash,
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: resto1.id,
      },
    });
    const owner1Token = signAccessToken({
      userId: owner1.id,
      email: owner1.email,
      role: owner1.role,
      restaurantId: resto1.id,
      tokenVersion: 0,
    });

    const owner2 = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.resto2OwnerEmail,
        phone: TEST_IDENTIFIERS.resto2OwnerPhone,
        passwordHash,
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: resto2.id,
      },
    });
    const owner2Token = signAccessToken({
      userId: owner2.id,
      email: owner2.email,
      role: owner2.role,
      restaurantId: resto2.id,
      tokenVersion: 0,
    });

    // Categories
    const cat1 = await prisma.category.create({
      data: {
        restaurantId: resto1.id,
        name: "Pizzas",
        isActive: true,
      },
    });
    const cat2 = await prisma.category.create({
      data: {
        restaurantId: resto2.id,
        name: "Burgers",
        isActive: true,
      },
    });

    // Menu Items
    const pizzaItem = await prisma.menuItem.create({
      data: {
        restaurantId: resto1.id,
        categoryId: cat1.id,
        name: "Margherita Pizza",
        price: 500.0,
        isAvailable: true,
      },
    });
    const burgerItem = await prisma.menuItem.create({
      data: {
        restaurantId: resto2.id,
        categoryId: cat2.id,
        name: "Classic Cheeseburger",
        price: 350.0,
        isAvailable: true,
      },
    });

    // Customer Address
    const addressA = await prisma.customerAddress.create({
      data: {
        customerId: customerA.id,
        addressLine: "Lazimpat, Kathmandu",
        district: "Kathmandu",
        latitude: 27.72,
        longitude: 85.317,
        isDefault: true,
      },
    });

    assert(Boolean(adminToken && customerAToken && owner1Token && owner2Token), "Fixtures initialized successfully");

    // Helper to checkout an order for Customer A
    async function createTestOrder(idempotencyKey: string, items = [{ menu_item_id: pizzaItem.id, quantity: 1 }]) {
      const res = await fetch(`${baseUrl}/orders/checkout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${customerAToken}`,
          "Idempotency-Key": idempotencyKey,
        },
        body: JSON.stringify({
          address_id: addressA.id,
          items,
          customer_notes: "Please deliver at main gate",
        }),
      });
      const data = await res.json();
      return { status: res.status, data };
    }

    // -----------------------------------------------------------------
    // 1. PAYMENT RECEIPT RECORDING & VERIFICATION TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 1. PAYMENT RECEIPT TESTS ===");

    // Create Order 1: 1 Margherita (500) + 60 delivery = 560
    const order1Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-111111111111");
    assert(order1Res.status === 201, "Order 1 placed for payment receipt testing (560 NPR)");
    const order1 = order1Res.data.data.order;
    const payment1Id = order1.payment.id;
    assert(order1.parentOrderStatus === ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING, "Order 1 initially SUBMITTED_WHATSAPP_PENDING");

    // WhatsApp coordination initiation moves order to PAYMENT_PENDING
    const waRes = await fetch(`${baseUrl}/orders/${order1.id}/initiate-whatsapp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    assert(waRes.status === 200, "WhatsApp coordination initiated yields HTTP 200");
    const waData = await waRes.json();
    assert(waData.data.order.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING, "Order status transitioned to PAYMENT_PENDING");

    // Test 1: Customer cannot record a receipt
    const customerReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customerAToken}`,
      },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-CUSTOMER-FAIL",
      }),
    });
    assert(customerReceiptRes.status === 403, "Customer cannot record receipt (HTTP 403)");

    // Test 2: Restaurant owner cannot record a receipt
    const ownerReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-OWNER-FAIL",
      }),
    });
    assert(ownerReceiptRes.status === 403, "Restaurant owner cannot record receipt (HTTP 403)");

    // Test 3: Unauthenticated actor rejected
    const unauthReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-UNAUTH-FAIL",
      }),
    });
    assert(unauthReceiptRes.status === 401, "Unauthenticated actor rejected with HTTP 401");

    // Test 4: Invalid payment method rejected
    const invalidMethodRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: "INVALID_CRYPTO",
        transaction_reference: "TXN-INVALID-METHOD",
      }),
    });
    assert(invalidMethodRes.status === 400, "Invalid payment method rejected with HTTP 400");

    // Test 5: Zero and negative amount rejected
    const zeroAmountRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 0.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-ZERO",
      }),
    });
    assert(zeroAmountRes.status === 400, "Zero amount receipt rejected with HTTP 400");

    const negAmountRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: -100.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-NEG",
      }),
    });
    assert(negAmountRes.status === 400, "Negative amount receipt rejected with HTTP 400");

    // Test 6: Malformed amount rejected
    const malformedAmountRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: "560.999", // more than 2 decimal places
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-MALFORMED",
      }),
    });
    assert(malformedAmountRes.status === 400, "Amount with > 2 decimal places rejected with HTTP 400");

    // Test 7: Partial payment results in PARTIALLY_PAID
    const partialReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 300.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-PARTIAL-300",
        notes: "Received partial advance payment of 300 NPR",
      }),
    });
    assert(partialReceiptRes.status === 201, "Admin partial receipt returns HTTP 201");
    const partialData = await partialReceiptRes.json();
    assert(partialData.data.payment.verificationStatus === PaymentVerificationStatus.PARTIALLY_PAID, "Payment status is PARTIALLY_PAID");
    assert(partialData.data.payment.totalActualReceipts === 300.0, "totalActualReceipts is exactly 300.00");
    assert(partialData.data.payment.outstandingAmount === 260.0, "outstandingAmount is exactly 260.00");

    // Verify parent order remains PAYMENT_PENDING during partial payment
    const checkOrderPartial = await prisma.parentOrder.findUnique({ where: { id: order1.id } });
    assert(checkOrderPartial?.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING, "ParentOrder remains PAYMENT_PENDING when partially paid");

    // Test 8: Duplicate transaction reference rejected
    const duplicateRefRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 260.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-PARTIAL-300", // duplicate reference!
      }),
    });
    assert(duplicateRefRes.status === 409, "Duplicate transaction reference rejected with HTTP 409");

    // Test 9: Remaining balance payment results in VERIFIED
    const completeReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 260.0,
        payment_method: PaymentMethod.KHALTI,
        transaction_reference: "TXN-COMPLETE-260",
        notes: "Balance payment completed via Khalti",
      }),
    });
    assert(completeReceiptRes.status === 201, "Admin second receipt returns HTTP 201");
    const completeData = await completeReceiptRes.json();
    assert(completeData.data.payment.verificationStatus === PaymentVerificationStatus.VERIFIED, "Payment status is now VERIFIED");
    assert(completeData.data.payment.totalActualReceipts === 560.0, "totalActualReceipts is 560.00");
    assert(completeData.data.payment.outstandingAmount === 0.0, "outstandingAmount is 0.00");

    // Verify parent order transitioned to PAYMENT_VERIFIED
    const checkOrderVerified = await prisma.parentOrder.findUnique({ where: { id: order1.id } });
    assert(checkOrderVerified?.parentOrderStatus === ParentOrderStatus.PAYMENT_VERIFIED, "ParentOrder transitioned to PAYMENT_VERIFIED upon full payment");

    // Test 10: Overpayment results in OVERPAID
    // Create Order 2: 350 + 80 = 430 NPR
    const order2Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-222222222222", [{ menu_item_id: burgerItem.id, quantity: 1 }]);
    assert(order2Res.status === 201, "Order 2 placed for overpayment testing (430 NPR)");
    const order2 = order2Res.data.data.order;
    const payment2Id = order2.payment.id;

    const overpayRes = await fetch(`${baseUrl}/admin/payments/${payment2Id}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 500.0, // Expected 430, paid 500
        payment_method: PaymentMethod.BANK_TRANSFER,
        transaction_reference: "TXN-OVERPAY-500",
        notes: "Customer sent 500 instead of 430",
      }),
    });
    assert(overpayRes.status === 201, "Overpayment receipt recorded with HTTP 201");
    const overpayData = await overpayRes.json();
    assert(overpayData.data.payment.verificationStatus === PaymentVerificationStatus.OVERPAID, "Payment status is OVERPAID");
    assert(overpayData.data.payment.overpaymentAmount === 70.0, "overpaymentAmount is exactly 70.00 NPR");
    const checkOrder2 = await prisma.parentOrder.findUnique({ where: { id: order2.id } });
    assert(checkOrder2?.parentOrderStatus === ParentOrderStatus.PAYMENT_VERIFIED, "ParentOrder transitioned to PAYMENT_VERIFIED even when OVERPAID");

    // Test 11: Audit log failure rolls back the receipt
    // Create Order 3
    const order3Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-333333333333");
    const order3 = order3Res.data.data.order;
    const payment3Id = order3.payment.id;

    PaymentTestFaultInjector.setFault("during_audit_log");
    try {
      const rollbackReceiptRes = await fetch(`${baseUrl}/admin/payments/${payment3Id}/receipts`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          amount: 560.0,
          payment_method: PaymentMethod.OTHER_MANUAL,
          transaction_reference: "TXN-FAULT-ROLLBACK",
        }),
      });
      assert(rollbackReceiptRes.status === 500, "Simulated fault during audit log returns HTTP 500");
    } finally {
      PaymentTestFaultInjector.setFault(null);
    }

    // Verify database transaction rolled back: no payment transaction and payment still PENDING
    const payment3TxCount = await prisma.paymentTransaction.count({ where: { paymentId: payment3Id } });
    assert(payment3TxCount === 0, "PaymentTransaction rolled back when audit log failed");
    const payment3Check = await prisma.payment.findUnique({ where: { id: payment3Id } });
    assert(payment3Check?.verificationStatus === PaymentVerificationStatus.PENDING, "Payment status remained PENDING after rollback");

    // Test 12: Admin can list pending payments
    const pendingListRes = await fetch(`${baseUrl}/admin/payments/pending?page=1&limit=10`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(pendingListRes.status === 200, "GET /admin/payments/pending returns HTTP 200");
    const pendingListData = await pendingListRes.json();
    assert(Array.isArray(pendingListData.data.payments), "Returns array of pending payments");
    assert(pendingListData.data.payments.some((p: any) => p.id === payment3Id), "Pending list includes pending payment");

    // Test 13: Admin can get single payment details with ledger history
    const paymentDetailRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(paymentDetailRes.status === 200, "GET /admin/payments/:id returns HTTP 200");
    const paymentDetail = (await paymentDetailRes.json()).data.payment;
    assert(paymentDetail.transactions.length === 2, "Payment 1 details has exactly 2 ledger transactions");
    assert(paymentDetail.transactions[0].type === TransactionType.RECEIPT, "Ledger entry 1 is RECEIPT");
    assert(paymentDetail.transactions[1].type === TransactionType.RECEIPT, "Ledger entry 2 is RECEIPT");

    // -----------------------------------------------------------------
    // 2. PARENT ORDER FORWARDING & SUB-ORDER STATE MACHINE TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 2. ORDER FORWARDING & SUB-ORDER STATE TESTS ===");

    // Test 14: Non-admin forwarding rejected
    const nonAdminForwardRes = await fetch(`${baseUrl}/admin/orders/${order1.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${customerAToken}` },
    });
    assert(nonAdminForwardRes.status === 403, "Customer cannot forward order (HTTP 403)");

    const ownerForwardRes = await fetch(`${baseUrl}/admin/orders/${order1.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${owner1Token}` },
    });
    assert(ownerForwardRes.status === 403, "Restaurant owner cannot forward order (HTTP 403)");

    // Test 15: Forwarding unpaid order rejected
    const unpaidForwardRes = await fetch(`${baseUrl}/admin/orders/${order3.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(unpaidForwardRes.status === 422, "Forwarding unpaid order rejected with HTTP 422 PAYMENT_NOT_VERIFIED");

    // Test 16: Admin successfully forwards verified Order 1
    const forwardRes = await fetch(`${baseUrl}/admin/orders/${order1.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(forwardRes.status === 200, "Admin order forward returns HTTP 200");
    const forwardedOrder = (await forwardRes.json()).data.order;
    assert(forwardedOrder.parentOrderStatus === ParentOrderStatus.IN_FULFILLMENT, "Parent order status is now IN_FULFILLMENT");
    const subOrder1 = forwardedOrder.subOrders[0];
    assert(subOrder1.subOrderStatus === SubOrderStatus.FORWARDED_TO_RESTAURANT, "Sub-order status is FORWARDED_TO_RESTAURANT");

    // Verify sub-order forwarded audit log was recorded
    const forwardAudit = await prisma.auditLog.findFirst({
      where: {
        entityId: subOrder1.id,
        action: "SUB_ORDER_FORWARDED",
      },
    });
    assert(Boolean(forwardAudit), "Audit log SUB_ORDER_FORWARDED created");

    // Test 17: Tenant isolation - Resto 2 owner cannot access Resto 1 sub-order
    const crossTenantGet = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}`, {
      headers: { Authorization: `Bearer ${owner2Token}` },
    });
    assert(crossTenantGet.status === 403, "Resto 2 owner cannot GET Resto 1 sub-order (HTTP 403 TENANT_ACCESS_DENIED)");

    const crossTenantPatch = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner2Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });
    assert(crossTenantPatch.status === 403, "Resto 2 owner cannot transition Resto 1 sub-order (HTTP 403 TENANT_ACCESS_DENIED)");

    // Test 18: Customer cannot transition sub-order
    const customerPatch = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customerAToken}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });
    assert(customerPatch.status === 403, "Customer cannot transition sub-order status (HTTP 403)");

    // Test 19: Invalid transition rejected (e.g. FORWARDED_TO_RESTAURANT -> DELIVERED directly)
    const invalidSkipTransition = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.DELIVERED }),
    });
    assert(invalidSkipTransition.status === 400, "Skipping directly to DELIVERED rejected with HTTP 400 INVALID_STATUS_TRANSITION");

    // Test 20: Restaurant 1 owner accepts order
    const acceptRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });
    assert(acceptRes.status === 200, "Resto 1 owner accepts sub-order with HTTP 200");
    const acceptData = await acceptRes.json();
    assert(acceptData.data.subOrder.subOrderStatus === SubOrderStatus.ACCEPTED, "Sub-order status is ACCEPTED");

    // Test 21: Idempotent duplicate accept returns current state cleanly
    const dupAcceptRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });
    assert(dupAcceptRes.status === 200, "Duplicate accept is safely handled as idempotent HTTP 200");

    // Test 22: Start preparation (ACCEPTED -> PREPARING)
    const prepRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.PREPARING }),
    });
    assert(prepRes.status === 200, "Resto 1 owner transitions to PREPARING");
    assert((await prepRes.json()).data.subOrder.subOrderStatus === SubOrderStatus.PREPARING, "Sub-order status is PREPARING");

    // Test 23: Food packaged (PREPARING -> READY_FOR_DELIVERY)
    const readyRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.READY_FOR_DELIVERY }),
    });
    assert(readyRes.status === 200, "Resto 1 owner transitions to READY_FOR_DELIVERY");
    assert((await readyRes.json()).data.subOrder.subOrderStatus === SubOrderStatus.READY_FOR_DELIVERY, "Sub-order status is READY_FOR_DELIVERY");

    // Test 24: Rider departs (READY_FOR_DELIVERY -> OUT_FOR_DELIVERY)
    const outRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.OUT_FOR_DELIVERY }),
    });
    assert(outRes.status === 200, "Resto 1 owner transitions to OUT_FOR_DELIVERY");
    assert((await outRes.json()).data.subOrder.subOrderStatus === SubOrderStatus.OUT_FOR_DELIVERY, "Sub-order status is OUT_FOR_DELIVERY");

    // Test 25: Customer receives order (OUT_FOR_DELIVERY -> DELIVERED)
    const deliveredRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.DELIVERED }),
    });
    assert(deliveredRes.status === 200, "Resto 1 marks sub-order DELIVERED with HTTP 200");
    assert((await deliveredRes.json()).data.subOrder.subOrderStatus === SubOrderStatus.DELIVERED, "Sub-order status is DELIVERED");

    // Verify parent order status derived as DELIVERED (since all sub-orders are delivered)
    const order1DeliveredCheck = await prisma.parentOrder.findUnique({ where: { id: order1.id } });
    assert(order1DeliveredCheck?.parentOrderStatus === ParentOrderStatus.DELIVERED, "Parent order derived as DELIVERED when all sub-orders are DELIVERED");

    // Test 26: Terminal status is immutable
    const terminalMutationRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: SubOrderStatus.CANCELLED }),
    });
    assert(terminalMutationRes.status === 400, "Mutating terminal DELIVERED status rejected with HTTP 400 TERMINAL_STATE_IMMUTABLE");

    // -----------------------------------------------------------------
    // 3. MULTI-SUB-ORDER DERIVATION & REFUND BOUNDARY TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 3. MULTI-SUB-ORDER DERIVATIONS & REFUNDS ===");

    // Create Order 4: Multi-restaurant order (1 pizza from Resto 1 + 1 burger from Resto 2)
    // Pizza: 500 + 60 = 560; Burger: 350 + 80 = 430; Total = 990
    const multiOrderRes = await createTestOrder("c3e98b01-4f11-4091-a1b1-444444444444", [
      { menu_item_id: pizzaItem.id, quantity: 1 },
      { menu_item_id: burgerItem.id, quantity: 1 },
    ]);
    assert(multiOrderRes.status === 201, "Multi-restaurant Order 4 placed (990 NPR total)");
    const multiOrder = multiOrderRes.data.data.order;
    assert(multiOrder.subOrders.length === 2, "Order 4 contains exactly 2 sub-orders");
    const multiPaymentId = multiOrder.payment.id;

    // Record exact payment of 990 for Order 4
    const payMultiRes = await fetch(`${baseUrl}/admin/payments/${multiPaymentId}/receipts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        amount: 990.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-MULTI-990",
      }),
    });
    assert(payMultiRes.status === 201, "Payment for Order 4 verified with HTTP 201");

    // Forward Order 4 to restaurants
    const forwardMultiRes = await fetch(`${baseUrl}/admin/orders/${multiOrder.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(forwardMultiRes.status === 200, "Order 4 forwarded to restaurants");
    const multiOrderForwarded = (await forwardMultiRes.json()).data.order;
    assert(multiOrderForwarded.parentOrderStatus === ParentOrderStatus.IN_FULFILLMENT, "Order 4 is IN_FULFILLMENT");

    const multiSubOrder1 = multiOrderForwarded.subOrders.find((s: any) => s.restaurantId === resto1.id);
    const multiSubOrder2 = multiOrderForwarded.subOrders.find((s: any) => s.restaurantId === resto2.id);

    // Test 27: Restaurant 1 accepts, prepares, and delivers Sub-order 1
    await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder1.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });
    await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder1.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.PREPARING }),
    });
    await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder1.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.READY_FOR_DELIVERY }),
    });
    await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder1.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.OUT_FOR_DELIVERY }),
    });
    await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder1.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.DELIVERED }),
    });

    // Test 28: Parent status is now PARTIALLY_DELIVERED (Sub-order 1 DELIVERED, Sub-order 2 still FORWARDED_TO_RESTAURANT)
    const checkPartialDelivered = await prisma.parentOrder.findUnique({ where: { id: multiOrder.id } });
    assert(checkPartialDelivered?.parentOrderStatus === ParentOrderStatus.PARTIALLY_DELIVERED, "Multi-order derived as PARTIALLY_DELIVERED");

    // Test 29: Restaurant 2 rejects Sub-order 2 (out of buns)
    const rejectSubOrder2 = await fetch(`${baseUrl}/restaurant/sub-orders/${multiSubOrder2.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner2Token}` },
      body: JSON.stringify({ status: SubOrderStatus.REJECTED, reason: "Out of burger buns" }),
    });
    assert(rejectSubOrder2.status === 200, "Resto 2 rejects Sub-order 2 with HTTP 200");

    // Test 30: When 1 delivered and 1 rejected -> Parent status becomes PARTIALLY_FULFILLED_CLOSED
    const checkPartiallyClosed = await prisma.parentOrder.findUnique({ where: { id: multiOrder.id } });
    assert(
      checkPartiallyClosed?.parentOrderStatus === ParentOrderStatus.PARTIALLY_FULFILLED_CLOSED,
      "Parent order derived as PARTIALLY_FULFILLED_CLOSED when remaining sub-orders rejected"
    );

    // Test 31: Rejection created a PENDING RefundRequest linked to payment and sub-order
    const refundForSubOrder2 = await prisma.refundRequest.findFirst({
      where: { subOrderId: multiSubOrder2.id },
    });
    assert(Boolean(refundForSubOrder2), "RefundRequest created for rejected sub-order");
    assert(refundForSubOrder2?.status === RefundRequestStatus.PENDING, "RefundRequest status is PENDING");
    assert(Number(refundForSubOrder2?.amount) === 430.0, "RefundRequest amount matches sub-order total (430.00 NPR)");
    assert(refundForSubOrder2?.paymentId === multiPaymentId, "RefundRequest correctly linked to payment");

    // Test 32: RefundRequest did NOT create a REFUND cash transaction (ledger remains intact)
    const refundTxCount = await prisma.paymentTransaction.count({
      where: { paymentId: multiPaymentId, type: TransactionType.REFUND },
    });
    assert(refundTxCount === 0, "No REFUND cash transaction created in ledger during Stage 4.3");

    // Test 33: All sub-orders rejected with payment verified -> CANCELLED_REFUND_PENDING
    // Create Order 5: 1 burger (430 NPR)
    const order5Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-555555555555", [
      { menu_item_id: burgerItem.id, quantity: 1 },
    ]);
    const order5 = order5Res.data.data.order;
    const payment5Id = order5.payment.id;

    // Verify payment for Order 5
    await fetch(`${baseUrl}/admin/payments/${payment5Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        amount: 430.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-ORDER5-430",
      }),
    });
    // Forward Order 5
    await fetch(`${baseUrl}/admin/orders/${order5.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const subOrder5 = order5.subOrders[0];
    // Reject Sub-order 5
    await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder5.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner2Token}` },
      body: JSON.stringify({ status: SubOrderStatus.REJECTED, reason: "Kitchen equipment malfunction" }),
    });

    // Parent order must be CANCELLED_REFUND_PENDING
    const checkOrder5 = await prisma.parentOrder.findUnique({ where: { id: order5.id } });
    assert(
      checkOrder5?.parentOrderStatus === ParentOrderStatus.CANCELLED_REFUND_PENDING,
      "Parent order derived as CANCELLED_REFUND_PENDING when all sub-orders rejected after payment"
    );

    // Test 34: All sub-orders cancelled without payment -> CANCELLED_NO_PAYMENT
    const derivedUnpaid = deriveParentOrderStatus(
      [SubOrderStatus.REJECTED],
      PaymentVerificationStatus.PENDING,
      false,
      ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING
    );
    assert(derivedUnpaid === ParentOrderStatus.CANCELLED_NO_PAYMENT, "Unpaid rejected order derives CANCELLED_NO_PAYMENT");

    // Test 35: Pure derivation matrix unit assertions for exhaustive combinations
    assert(
      deriveParentOrderStatus([SubOrderStatus.DELIVERED, SubOrderStatus.DELIVERED], PaymentVerificationStatus.VERIFIED, false) ===
        ParentOrderStatus.DELIVERED,
      "Matrix: [DELIVERED, DELIVERED] -> DELIVERED"
    );
    assert(
      deriveParentOrderStatus([SubOrderStatus.DELIVERED, SubOrderStatus.CANCELLED], PaymentVerificationStatus.VERIFIED, true) ===
        ParentOrderStatus.PARTIALLY_FULFILLED_CLOSED,
      "Matrix: [DELIVERED, CANCELLED] -> PARTIALLY_FULFILLED_CLOSED"
    );
    assert(
      deriveParentOrderStatus([SubOrderStatus.DELIVERED, SubOrderStatus.PREPARING], PaymentVerificationStatus.VERIFIED, false) ===
        ParentOrderStatus.PARTIALLY_DELIVERED,
      "Matrix: [DELIVERED, PREPARING] -> PARTIALLY_DELIVERED"
    );
    assert(
      deriveParentOrderStatus([SubOrderStatus.CANCELLED, SubOrderStatus.REJECTED], PaymentVerificationStatus.VERIFIED, true) ===
        ParentOrderStatus.CANCELLED_REFUND_PENDING,
      "Matrix: [CANCELLED, REJECTED] with pending refund -> CANCELLED_REFUND_PENDING"
    );
    assert(
      deriveParentOrderStatus([SubOrderStatus.CANCELLED], PaymentVerificationStatus.REFUNDED, false) ===
        ParentOrderStatus.CANCELLED_REFUNDED,
      "Matrix: [CANCELLED] with REFUNDED payment -> CANCELLED_REFUNDED"
    );
    assert(
      deriveParentOrderStatus([SubOrderStatus.FORWARDED_TO_RESTAURANT, SubOrderStatus.ACCEPTED], PaymentVerificationStatus.VERIFIED, false) ===
        ParentOrderStatus.IN_FULFILLMENT,
      "Matrix: [FORWARDED, ACCEPTED] -> IN_FULFILLMENT"
    );

    // -----------------------------------------------------------------
    // 3B. EMERGENCY CANCELLATION, CONCURRENCY & BOUNDARY TESTS
    // -----------------------------------------------------------------
    console.log("\n=== 3B. EMERGENCY CANCELLATION, CONCURRENCY & BOUNDARIES ===");

    // Test 36: Direct client status modification on parent orders is blocked (no client endpoint)
    const clientParentStatusPatch = await fetch(`${baseUrl}/orders/${order1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customerAToken}`,
      },
      body: JSON.stringify({ status: ParentOrderStatus.DELIVERED }),
    });
    assert(clientParentStatusPatch.status === 404, "Customer cannot directly mutate parent order status (HTTP 404)");

    const restoParentStatusPatch = await fetch(`${baseUrl}/orders/${order1.id}/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner1Token}`,
      },
      body: JSON.stringify({ status: ParentOrderStatus.DELIVERED }),
    });
    assert(
      restoParentStatusPatch.status === 403 || restoParentStatusPatch.status === 404,
      "Restaurant staff cannot directly mutate parent order status (HTTP 403 or 404)"
    );

    // Test 37: Emergency cancellation from ACCEPTED status
    // Create Order 6: 1 pizza (560 NPR)
    const order6Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-666666666666", [
      { menu_item_id: pizzaItem.id, quantity: 1 },
    ]);
    const order6 = order6Res.data.data.order;
    const payment6Id = order6.payment.id;

    // Pay and forward Order 6
    await fetch(`${baseUrl}/admin/payments/${payment6Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-ORDER6-560",
      }),
    });
    await fetch(`${baseUrl}/admin/orders/${order6.id}/forward`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });

    const subOrder6 = order6.subOrders[0];
    // Resto 1 accepts
    await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder6.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.ACCEPTED }),
    });

    // Emergency cancellation from ACCEPTED
    const cancelRes = await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder6.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.CANCELLED, reason: "Kitchen oven malfunction" }),
    });
    assert(cancelRes.status === 200, "Emergency cancellation of ACCEPTED sub-order returns HTTP 200");
    assert((await cancelRes.json()).data.subOrder.subOrderStatus === SubOrderStatus.CANCELLED, "Sub-order status transitioned to CANCELLED");

    // Verify refund request was generated
    const refundsForOrder6 = await prisma.refundRequest.findMany({
      where: { subOrderId: subOrder6.id },
    });
    assert(refundsForOrder6.length === 1, "Exactly 1 RefundRequest created on emergency cancellation");
    assert(refundsForOrder6[0].status === RefundRequestStatus.PENDING, "RefundRequest status is PENDING");
    assert(Number(refundsForOrder6[0].amount) === 560.0, "RefundRequest amount matches sub-order total (560.00 NPR)");

    // Test 38: Idempotent cancellation does not duplicate refund requests
    await fetch(`${baseUrl}/restaurant/sub-orders/${subOrder6.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({ status: SubOrderStatus.CANCELLED, reason: "Kitchen oven malfunction" }),
    });
    const refundsAfterDup = await prisma.refundRequest.findMany({
      where: { subOrderId: subOrder6.id },
    });
    assert(refundsAfterDup.length === 1, "Duplicate cancellation does NOT create duplicate refund requests");

    // Test 39: Refund payout completion endpoint is strictly not present in Stage 4.3 (or validates body in 4.4.3)
    const refundCompleteRes = await fetch(`${baseUrl}/admin/refunds/${refundsForOrder6[0].id}/complete`, {
      method: "POST",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(refundCompleteRes.status === 404 || refundCompleteRes.status === 400, "Refund payout endpoint not present in Stage 4.3 (HTTP 404)");

    // Test 40: Concurrent payment receipts on same payment are safely serialized
    // Create Order 7: 2 burgers = 700 + 80 = 780 NPR
    const order7Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-777777777777", [
      { menu_item_id: burgerItem.id, quantity: 2 },
    ]);
    const order7 = order7Res.data.data.order;
    const payment7Id = order7.payment.id;

    // Send two concurrent receipts of 390 each
    const [concurrent1, concurrent2] = await Promise.all([
      fetch(`${baseUrl}/admin/payments/${payment7Id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          amount: 390.0,
          payment_method: PaymentMethod.ESEWA,
          transaction_reference: "TXN-CONCURRENT-A",
        }),
      }),
      fetch(`${baseUrl}/admin/payments/${payment7Id}/receipts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({
          amount: 390.0,
          payment_method: PaymentMethod.KHALTI,
          transaction_reference: "TXN-CONCURRENT-B",
        }),
      }),
    ]);

    assert(concurrent1.status === 201 && concurrent2.status === 201, "Both concurrent payment receipts succeed (HTTP 201)");
    const finalPayment7 = await prisma.payment.findUnique({
      where: { id: payment7Id },
      include: { transactions: true },
    });
    assert(finalPayment7?.verificationStatus === PaymentVerificationStatus.VERIFIED, "Concurrent receipts resolved final payment status to VERIFIED");
    const totalCash7 = finalPayment7?.transactions.reduce((sum, t) => sum.add(new Prisma.Decimal(t.amount)), new Prisma.Decimal(0));
    assert(totalCash7?.toNumber() === 780.0, "Concurrent ledger balance exact: 780.00 NPR");

    // -----------------------------------------------------------------
    // 3C. RECEIPT REVERSAL ENGINE & AVAILABLE FUNDS TESTS (STAGE 4.4.1)
    // -----------------------------------------------------------------
    console.log("\n=== 3C. RECEIPT REVERSAL ENGINE & AVAILABLE FUNDS TESTS ===");

    // Find sample payment transaction
    const anyTx = await prisma.paymentTransaction.findFirst({
      where: { paymentId: payment1Id },
    });
    assert(Boolean(anyTx), "Found sample payment transaction in DB for reversal testing");

    // Authorization checks for reversal endpoint
    const unauthReversalRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        target_transaction_id: anyTx!.id,
        amount: "100.00",
        reversal_reference: "REV-UNAUTH",
        reason: "Unauthorized attempt",
      }),
    });
    assert(unauthReversalRes.status === 401, "Unauthenticated reversal returns HTTP 401");

    const custReversalRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${customerAToken}` },
      body: JSON.stringify({
        target_transaction_id: anyTx!.id,
        amount: "100.00",
        reversal_reference: "REV-CUST-FORBIDDEN",
        reason: "Customer cannot reverse",
      }),
    });
    assert(custReversalRes.status === 403, "Customer cannot reverse receipt (HTTP 403)");

    const restoReversalRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${owner1Token}` },
      body: JSON.stringify({
        target_transaction_id: anyTx!.id,
        amount: "100.00",
        reversal_reference: "REV-RESTO-FORBIDDEN",
        reason: "Resto staff cannot reverse",
      }),
    });
    assert(restoReversalRes.status === 403, "Restaurant staff cannot reverse receipt (HTTP 403)");

    // Validation failures for invalid payloads
    const invalidUuidRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: "not-a-uuid",
        amount: "100.00",
        reversal_reference: "REV-BAD-UUID",
        reason: "Invalid UUID test",
      }),
    });
    assert(invalidUuidRes.status === 400, "Invalid target_transaction_id UUID rejected with HTTP 400");

    const zeroReversalRes = await fetch(`${baseUrl}/admin/payments/${payment1Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: anyTx!.id,
        amount: "0.00",
        reversal_reference: "REV-ZERO",
        reason: "Zero amount test",
      }),
    });
    assert(zeroReversalRes.status === 400, "Zero reversal amount rejected with HTTP 400");

    // Full reversal returns payment to PENDING and parent order to PAYMENT_PENDING
    // Create dedicated Order 8: 1 burger (350) + 80 delivery = 430 NPR
    const order8Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-888888888888", [
      { menu_item_id: burgerItem.id, quantity: 1 },
    ]);
    const order8 = order8Res.data.data.order;
    const payment8Id = order8.payment.id;

    // Record receipt of 430 NPR
    const receipt8Res = await fetch(`${baseUrl}/admin/payments/${payment8Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        amount: 430.0,
        payment_method: PaymentMethod.ESEWA,
        transaction_reference: "TXN-REV-8-FULL",
        notes: "Full receipt for reversal test",
      }),
    });
    assert(receipt8Res.status === 201, "Receipt for Order 8 recorded with HTTP 201");
    const receipt8Data = await receipt8Res.json();
    const target8TxId = receipt8Data.data.payment.transactions[0].id;
    assert(receipt8Data.data.payment.verificationStatus === PaymentVerificationStatus.VERIFIED, "Payment 8 is VERIFIED");

    // Check parent order is PAYMENT_VERIFIED
    const order8BeforeRev = await prisma.parentOrder.findUnique({ where: { id: order8.id } });
    assert(order8BeforeRev?.parentOrderStatus === ParentOrderStatus.PAYMENT_VERIFIED, "Order 8 is PAYMENT_VERIFIED before reversal");

    // Perform full reversal of 430 NPR
    const fullRevRes = await fetch(`${baseUrl}/admin/payments/${payment8Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target8TxId,
        amount: "430.00",
        reversal_reference: "REV-ORDER8-FULL",
        reason: "Bank transaction bounced due to NSF",
      }),
    });
    assert(fullRevRes.status === 201, "Full reversal recorded with HTTP 201");
    const fullRevData = (await fullRevRes.json()).data.payment;
    assert(fullRevData.verificationStatus === PaymentVerificationStatus.PENDING, "Payment verification status reverted to PENDING");
    assert(fullRevData.totalActualReceipts === 430.0, "totalActualReceipts remains 430.00");
    assert(fullRevData.totalReceiptReversals === 430.0, "totalReceiptReversals is 430.00");
    assert(fullRevData.actualNetCashReceived === 0.0, "actualNetCashReceived is 0.00");
    assert(fullRevData.outstandingAmount === 430.0, "outstandingAmount is 430.00");
    assert(fullRevData.availableRefundableFunds === 0.0, "availableRefundableFunds is 0.00");

    const order8AfterRev = await prisma.parentOrder.findUnique({ where: { id: order8.id } });
    assert(order8AfterRev?.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING, "ParentOrder reverted to PAYMENT_PENDING upon full reversal");

    // Reversal targeting an already fully-reversed receipt rejected with HTTP 422
    const overRevRes = await fetch(`${baseUrl}/admin/payments/${payment8Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target8TxId,
        amount: "50.00",
        reversal_reference: "REV-ORDER8-EXCESS",
        reason: "Excessive reversal attempt",
      }),
    });
    assert(overRevRes.status === 422, "Excessive reversal beyond original receipt rejected with HTTP 422");
    const overRevJson = await overRevRes.json();
    assert(overRevJson.error?.code === "REVERSAL_AMOUNT_EXCEEDS_RECEIPT", "Rejection error code is REVERSAL_AMOUNT_EXCEEDS_RECEIPT");

    // Partial reversal and duplicate reference checks
    // Create Order 9 for partial reversal tests: 1 pizza = 560 NPR
    const order9Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-999999999999", [
      { menu_item_id: pizzaItem.id, quantity: 1 },
    ]);
    const order9 = order9Res.data.data.order;
    const payment9Id = order9.payment.id;

    const receipt9Res = await fetch(`${baseUrl}/admin/payments/${payment9Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.KHALTI,
        transaction_reference: "TXN-REV-9-PARTIAL",
      }),
    });
    assert(receipt9Res.status === 201, "Receipt for Order 9 recorded with HTTP 201");
    const receipt9Data = await receipt9Res.json();
    const target9TxId = receipt9Data.data.payment.transactions[0].id;

    // Partial reversal 1: 200 NPR
    const partialRev1Res = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target9TxId,
        amount: "200.00",
        reversal_reference: "REV-ORDER9-PART1",
        reason: "Customer dispute partial reversal",
      }),
    });
    assert(partialRev1Res.status === 201, "Partial reversal 1 recorded with HTTP 201");
    const partial1Data = (await partialRev1Res.json()).data.payment;
    assert(partial1Data.verificationStatus === PaymentVerificationStatus.PARTIALLY_PAID, "Payment status became PARTIALLY_PAID after partial reversal");
    assert(partial1Data.totalReceiptReversals === 200.0, "totalReceiptReversals is 200.00");
    assert(partial1Data.actualNetCashReceived === 360.0, "actualNetCashReceived is 360.00");
    assert(partial1Data.outstandingAmount === 200.0, "outstandingAmount is 200.00");
    assert(partial1Data.availableRefundableFunds === 360.0, "availableRefundableFunds is 360.00");

    // Duplicate reversal reference rejected with HTTP 409
    const dupRevRes = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target9TxId,
        amount: "100.00",
        reversal_reference: "REV-ORDER9-PART1",
        reason: "Duplicate reference test",
      }),
    });
    assert(dupRevRes.status === 409, "Duplicate reversal reference rejected with HTTP 409");

    // Reversal exceeding remaining 360 NPR balance rejected
    const excessPartialRes = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target9TxId,
        amount: "400.00",
        reversal_reference: "REV-ORDER9-EXCESS2",
        reason: "Exceeds remaining 360",
      }),
    });
    assert(excessPartialRes.status === 422, "Reversal exceeding remaining receipt balance rejected with HTTP 422");

    // Exact remainder reversal (360 NPR) succeeds
    const partialRev2Res = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target9TxId,
        amount: "360.00",
        reversal_reference: "REV-ORDER9-PART2",
        reason: "Remainder reversal",
      }),
    });
    assert(partialRev2Res.status === 201, "Exact remainder reversal succeeds with HTTP 201");
    const partial2Data = (await partialRev2Res.json()).data.payment;
    assert(partial2Data.totalReceiptReversals === 560.0, "Cumulative totalReceiptReversals is 560.00");
    assert(partial2Data.verificationStatus === PaymentVerificationStatus.PENDING, "Payment returns to PENDING after full remainder reversal");

    // Cross-payment reversal rejected (target from Payment 8 used on Payment 9)
    const crossPaymentRes = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target8TxId,
        amount: "10.00",
        reversal_reference: "REV-CROSS-PAYMENT",
        reason: "Cross payment attempt",
      }),
    });
    assert(crossPaymentRes.status === 422, "Target receipt belonging to different payment rejected with HTTP 422");
    const crossJson = await crossPaymentRes.json();
    assert(crossJson.error?.code === "PAYMENT_MISMATCH", "Cross payment error code is PAYMENT_MISMATCH");

    // Reversal targeting non-RECEIPT transaction rejected with HTTP 422
    const reversalTx = partial2Data.transactions.find((t: any) => t.type === TransactionType.REVERSAL);
    assert(Boolean(reversalTx), "Found reversal transaction in ledger");
    const targetReversalRes = await fetch(`${baseUrl}/admin/payments/${payment9Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: reversalTx.id,
        amount: "50.00",
        reversal_reference: "REV-TARGET-REVERSAL",
        reason: "Targeting a reversal is invalid",
      }),
    });
    assert(targetReversalRes.status === 422, "Targeting a non-RECEIPT transaction rejected with HTTP 422");
    const targetRevJson = await targetReversalRes.json();
    assert(targetRevJson.error?.code === "INVALID_REVERSAL_TARGET", "Error code is INVALID_REVERSAL_TARGET");

    // Retained net cash protection (reversal cannot drop net cash below completed refunds)
    // Create Order 10: 560 NPR
    const order10Res = await createTestOrder("c3e98b01-4f11-4091-a1b1-aaaaaaaaaaaa", [
      { menu_item_id: pizzaItem.id, quantity: 1 },
    ]);
    const order10 = order10Res.data.data.order;
    const payment10Id = order10.payment.id;
    const receipt10Res = await fetch(`${baseUrl}/admin/payments/${payment10Id}/receipts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        amount: 560.0,
        payment_method: PaymentMethod.BANK_TRANSFER,
        transaction_reference: "TXN-REV-10-CASH",
      }),
    });
    assert(receipt10Res.status === 201, "Receipt for Order 10 recorded with HTTP 201");
    const target10TxId = (await receipt10Res.json()).data.payment.transactions[0].id;

    // Insert a test completed REFUND into payment_transactions directly (with refund_request)
    const mockRefundReq = await prisma.refundRequest.create({
      data: {
        parentOrderId: order10.id,
        subOrderId: order10.subOrders[0].id,
        paymentId: payment10Id,
        amount: new Prisma.Decimal("300.00"),
        status: RefundRequestStatus.COMPLETED,
        reason: "Test completed refund for net cash protection check",
        requestedBy: adminUser.id,
        processedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
        refundReference: "REF-TEST-COMPLETED-300",
      },
    });

    // Create append-only REFUND transaction
    await prisma.paymentTransaction.create({
      data: {
        paymentId: payment10Id,
        type: TransactionType.REFUND,
        amount: new Prisma.Decimal("300.00"),
        paymentMethod: PaymentMethod.BANK_TRANSFER,
        transactionReference: "RFND-ORDER10-COMPLETED",
        refundRequestId: mockRefundReq.id,
        performedBy: adminUser.id,
      },
    });

    // Net cash is now 560 - 300 = 260. Attempting to reverse 300 NPR would drop net cash to -40 NPR
    const cashDropRes = await fetch(`${baseUrl}/admin/payments/${payment10Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target10TxId,
        amount: "300.00",
        reversal_reference: "REV-ORDER10-DROPCASH",
        reason: "Would drop net cash below completed refunds",
      }),
    });
    assert(cashDropRes.status === 422, "Reversal dropping net cash below completed refunds rejected with HTTP 422");
    const cashDropJson = await cashDropRes.json();
    assert(cashDropJson.error?.code === "REVERSAL_EXCEEDS_RETAINED_CASH", "Error code is REVERSAL_EXCEEDS_RETAINED_CASH");

    // Reversal within retained net cash (e.g. 200 <= 260) succeeds
    const validCashRevRes = await fetch(`${baseUrl}/admin/payments/${payment10Id}/reversals`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({
        target_transaction_id: target10TxId,
        amount: "200.00",
        reversal_reference: "REV-ORDER10-VALIDCASH",
        reason: "Valid reversal within retained net cash",
      }),
    });
    assert(validCashRevRes.status === 201, "Reversal within retained net cash succeeds with HTTP 201");
    const validCashData = (await validCashRevRes.json()).data.payment;
    assert(validCashData.totalCompletedRefunds === 300.0, "totalCompletedRefunds is 300.00");
    assert(validCashData.totalReceiptReversals === 200.0, "totalReceiptReversals is 200.00");
    assert(validCashData.actualNetCashReceived === 60.0, "actualNetCashReceived is 60.00 (560 - 200 - 300)");

    // availableRefundableFunds and pendingRefundCommitments accounting
    await prisma.refundRequest.create({
      data: {
        parentOrderId: order10.id,
        subOrderId: order10.subOrders[0].id,
        paymentId: payment10Id,
        amount: new Prisma.Decimal("50.00"),
        status: RefundRequestStatus.PENDING,
        reason: "Pending refund commitment test",
        requestedBy: adminUser.id,
        refundMethod: PaymentMethod.BANK_TRANSFER,
      },
    });

    const payment10Details = await fetch(`${baseUrl}/admin/payments/${payment10Id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(payment10Details.status === 200, "Fetch Payment 10 details returns HTTP 200");
    const p10Data = (await payment10Details.json()).data.payment;
    assert(p10Data.pendingRefundCommitments === 50.0, "pendingRefundCommitments is exactly 50.00 NPR");
    assert(p10Data.availableRefundableFunds === 10.0, "availableRefundableFunds is exactly 10.00 NPR (60 net cash - 50 commitments)");

    // Database trigger trg_validate_payment_reversal strictly blocks invalid reversals at SQL level
    let sqlTriggerBlocked = false;
    try {
      await prisma.$executeRaw`
        INSERT INTO payment_transactions (
          payment_id, type, amount, payment_method, transaction_reference, target_transaction_id, performed_by
        ) VALUES (
          ${payment10Id}::uuid,
          'REVERSAL'::transaction_type_enum,
          9999.00,
          'BANK_TRANSFER'::payment_method_enum,
          'RAW-SQL-OVER-REVERSAL',
          ${target10TxId}::uuid,
          ${adminUser.id}::uuid
        );
      `;
    } catch (err: any) {
      sqlTriggerBlocked = true;
    }
    assert(sqlTriggerBlocked, "Database trigger trg_validate_payment_reversal strictly blocked SQL insert exceeding receipt");

    // Audit log PAYMENT_REVERSAL_RECORDED written atomically
    const reversalAudit = await prisma.auditLog.findFirst({
      where: {
        action: "PAYMENT_REVERSAL_RECORDED",
        entityName: "PaymentTransaction",
      },
      orderBy: { createdAt: "desc" },
    });
    assert(Boolean(reversalAudit), "Audit log PAYMENT_REVERSAL_RECORDED created for reversal");
    assert(reversalAudit?.userId === adminUser.id, "Audit log correctly attributes admin as performer");

    // -----------------------------------------------------------------
    // 4. DATABASE INTEGRITY: APPEND-ONLY LEDGER TRIGGER ENFORCEMENT
    // -----------------------------------------------------------------
    console.log("\n=== 4. DATABASE INTEGRITY TESTS ===");

    // Test 36: Direct UPDATE on payment_transactions rejected by database trigger
    let triggerUpdatePrevented = false;
    try {
      await prisma.$executeRaw`
        UPDATE payment_transactions
        SET amount = 9999.00
        WHERE id = ${anyTx!.id}::uuid
      `;
    } catch (err: any) {
      triggerUpdatePrevented = true;
    }
    assert(triggerUpdatePrevented, "Database trigger trg_protect_payment_transactions strictly blocked UPDATE mutation");

    // Test 37: Direct DELETE on payment_transactions rejected by database trigger
    let triggerDeletePrevented = false;
    try {
      await prisma.$executeRaw`
        DELETE FROM payment_transactions
        WHERE id = ${anyTx!.id}::uuid
      `;
    } catch (err: any) {
      triggerDeletePrevented = true;
    }
    assert(triggerDeletePrevented, "Database trigger trg_protect_payment_transactions strictly blocked DELETE mutation");

    // -----------------------------------------------------------------
    // 5. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES
    // -----------------------------------------------------------------
    console.log("\n=== 5. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES ===");

    await cleanupStage43Data();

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
      prisma.user.count({ where: { email: { startsWith: "p4stage3." } } }),
      prisma.refreshToken.count({ where: { user: { email: { startsWith: "p4stage3." } } } }),
      prisma.restaurant.count({ where: { slug: { startsWith: "p4stage3-" } } }),
      prisma.category.count({ where: { restaurant: { slug: { startsWith: "p4stage3-" } } } }),
      prisma.menuItem.count({ where: { restaurant: { slug: { startsWith: "p4stage3-" } } } }),
      prisma.customerAddress.count({ where: { customer: { email: { startsWith: "p4stage3." } } } }),
      prisma.customerFavoriteItem.count({ where: { customer: { email: { startsWith: "p4stage3." } } } }),
      prisma.customerFavoriteRestaurant.count({ where: { customer: { email: { startsWith: "p4stage3." } } } }),
      prisma.parentOrder.count({ where: { customer: { email: { startsWith: "p4stage3." } } } }),
      prisma.restaurantSubOrder.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage3." } } } } }),
      prisma.orderItem.count({ where: { subOrder: { restaurant: { slug: { startsWith: "p4stage3-" } } } } }),
      prisma.payment.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage3." } } } } }),
      prisma.paymentAdjustment.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4stage3." } } } } } }),
      prisma.paymentTransaction.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4stage3." } } } } } }),
      prisma.refundRequest.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage3." } } } } }),
      prisma.review.count({ where: { customer: { email: { startsWith: "p4stage3." } } } }),
      prisma.auditLog.count({ where: { user: { email: { startsWith: "p4stage3." } } } }),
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
    PaymentTestFaultInjector.setFault(null);
    await cleanupStage43Data();
    if (server) {
      server.close();
    }
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`STAGE 4.3 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage43Tests().catch((err) => {
  console.error("Stage 4.3 Test execution failed:", err);
  process.exit(1);
});
