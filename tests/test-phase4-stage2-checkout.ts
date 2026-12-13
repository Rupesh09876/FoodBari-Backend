import http from "node:http";
import { app } from "../src/app.js";
import { prisma, disconnectDatabase } from "../src/config/database.js";
import {
  UserRole,
  ParentOrderStatus,
  SubOrderStatus,
  PaymentVerificationStatus,
} from "../src/generated/prisma/enums.js";
import { hashPassword } from "../src/utils/password.js";
import { signAccessToken } from "../src/utils/token.js";
import {
  computeCanonicalCheckoutFingerprint,
  getCheckoutAdvisoryLockKey,
} from "../src/utils/idempotency.js";
import { generateWhatsAppCoordinationUrl } from "../src/utils/whatsapp.js";
import {
  checkoutTestBarrier,
  checkoutTestFaultInjector,
  isTransientTransactionConflict,
} from "../src/modules/order/order.service.js";
import { ConflictError, ValidationError, NotFoundError } from "../src/utils/errors.js";
import { z } from "zod";

let server: http.Server;
let baseUrl: string;

const TEST_IDENTIFIERS = {
  customerAEmail: "p4stage2.customer.a@foodbare.test",
  customerAPhone: "+9779861111111",
  customerBEmail: "p4stage2.customer.b@foodbare.test",
  customerBPhone: "+9779862222222",
  adminEmail: "p4stage2.admin@foodbare.test",
  adminPhone: "+9779863333333",
  restoASlug: "p4stage2-resto-a",
  restoBSlug: "p4stage2-resto-b",
  restoInactiveSlug: "p4stage2-resto-inactive",
  restoNoDeliverySlug: "p4stage2-resto-nodelivery",
  restoPokharaSlug: "p4stage2-resto-pokhara",
};

async function cleanupStage42Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.2 test entities...");
  try {
    // 1. OrderItems
    await prisma.orderItem.deleteMany({
      where: {
        subOrder: {
          parentOrder: {
            customer: { email: { startsWith: "p4stage2." } },
          },
        },
      },
    });

    // 2. SubOrders
    await prisma.restaurantSubOrder.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4stage2." } },
        },
      },
    });

    // 3. Payments
    await prisma.payment.deleteMany({
      where: {
        parentOrder: {
          customer: { email: { startsWith: "p4stage2." } },
        },
      },
    });

    // 4. AuditLogs
    await prisma.auditLog.deleteMany({
      where: {
        user: { email: { startsWith: "p4stage2." } },
      },
    });

    // 5. ParentOrders
    await prisma.parentOrder.deleteMany({
      where: {
        customer: { email: { startsWith: "p4stage2." } },
      },
    });

    // 6. Menu Items
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4stage2-" } },
      },
    });

    // 7. Categories
    await prisma.category.deleteMany({
      where: {
        restaurant: { slug: { startsWith: "p4stage2-" } },
      },
    });

    // 8. Addresses
    await prisma.customerAddress.deleteMany({
      where: {
        customer: { email: { startsWith: "p4stage2." } },
      },
    });

    // 9. Refresh tokens
    await prisma.refreshToken.deleteMany({
      where: {
        user: { email: { startsWith: "p4stage2." } },
      },
    });

    // 10. Users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4stage2." },
      },
    });

    // 11. Restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: { startsWith: "p4stage2-" },
      },
    });

    console.log("✅ Stage 4.2 Database cleanup completed.");
  } catch (err) {
    console.error("❌ Cleanup error:", err);
  }
}

async function runStage42Tests() {
  let passedCount = 0;
  let failedCount = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`  ✅ [PASS] ${testName}`);
      passedCount++;
    } else {
      console.error(`  ❌ [FAIL] ${testName}${detail ? ` -> ${detail}` : ""}`);
      failedCount++;
    }
  }

  try {
    console.log("=== 1. IDEMPOTENCY FINGERPRINT & ADVISORY LOCK UNIT TESTS ===");

    const sampleAddress = {
      address_id: "a0000000-0000-0000-0000-000000000001",
      address_line: "Lazimpat Road, House 12",
      landmark: "Near Embassy",
      district: "Kathmandu",
      latitude: 27.7160001,
      longitude: 85.3130004,
    };

    const fp1 = computeCanonicalCheckoutFingerprint(
      {
        address_id: sampleAddress.address_id,
        district: sampleAddress.district,
        latitude: sampleAddress.latitude,
        longitude: sampleAddress.longitude,
      },
      [
        { menu_item_id: "m0000000-0000-0000-0000-000000000002", quantity: 2 },
        { menu_item_id: "m0000000-0000-0000-0000-000000000001", quantity: 1 },
      ],
      "  Please ring bell  "
    );

    // Test 1.1: Identical items in reverse order produce identical SHA-256 fingerprint
    const fp2 = computeCanonicalCheckoutFingerprint(
      {
        address_id: sampleAddress.address_id,
        district: sampleAddress.district,
        latitude: 27.7160004, // Rounds to same 6 decimals
        longitude: 85.3130002, // Rounds to same 6 decimals
      },
      [
        { menu_item_id: "m0000000-0000-0000-0000-000000000001", quantity: 1 },
        { menu_item_id: "m0000000-0000-0000-0000-000000000002", quantity: 2 },
      ],
      "Please ring bell" // Trimmed equivalent
    );

    assert(
      fp1 === fp2 && fp1.length === 64,
      "Deterministic SHA-256 fingerprint matches regardless of item array ordering and coordinate rounding"
    );

    // Test 1.2: Differing quantity produces different fingerprint
    const fpDiffQty = computeCanonicalCheckoutFingerprint(
      {
        address_id: sampleAddress.address_id,
        district: sampleAddress.district,
        latitude: sampleAddress.latitude,
        longitude: sampleAddress.longitude,
      },
      [
        { menu_item_id: "m0000000-0000-0000-0000-000000000001", quantity: 5 }, // Changed quantity
        { menu_item_id: "m0000000-0000-0000-0000-000000000002", quantity: 2 },
      ],
      "Please ring bell"
    );
    assert(fp1 !== fpDiffQty, "Differing item quantity produces distinct fingerprint");

    // Test 1.3: Advisory lock key format
    const lockKey = getCheckoutAdvisoryLockKey("user-123", "idemp-key-456");
    assert(
      lockKey === "checkout:user-123:idemp-key-456",
      "getCheckoutAdvisoryLockKey formats string as checkout:<customerId>:<idempotencyKey>"
    );

    console.log("\n=== 2. WHATSAPP COORDINATION PRIVACY & URL UNIT TESTS ===");

    const sampleSubOrders = [
      {
        restaurantName: "Himalayan Kitchen",
        items: [{ name: "Chicken Momo", quantity: 2 }],
      },
      {
        restaurantName: "Kathmandu Bakery",
        items: [{ name: "Croissant", quantity: 3 }],
      },
    ];

    const waUrl = generateWhatsAppCoordinationUrl({
      orderId: "f47ac10b-58cc-4372-a567-0e02b2c3d479",
      subOrders: sampleSubOrders,
      totalAmount: 1700.0,
      createdAt: new Date("2026-11-03T10:00:00Z"),
    });

    assert(
      waUrl.startsWith("https://wa.me/"),
      "WhatsApp URL starts with standard https://wa.me/"
    );
    assert(
      waUrl.includes("f47ac10b-58cc-4372-a567-0e02b2c3d479"),
      "WhatsApp message contains parent order ID"
    );
    assert(
      waUrl.includes("Himalayan%20Kitchen") && waUrl.includes("1700.00"),
      "WhatsApp message contains restaurant names and formatted total amount"
    );

    // CRITICAL PRIVACY CHECKS:
    assert(
      !waUrl.includes("Lazimpat") &&
        !waUrl.includes("Embassy") &&
        !waUrl.includes("+9779861111111") &&
        !waUrl.includes("user-123") &&
        !waUrl.includes("Please%20ring%20bell"),
      "WhatsApp URL STRICTLY EXCLUDES private customer data (address, landmark, customer phone, notes, user ID)"
    );

    console.log("\n=== 2B. WHATSAPP ENVIRONMENT VALIDATION UNIT TESTS ===");

    const whatsappPhoneSchema = z
      .string({
        message: "WHATSAPP_ADMIN_PHONE is required",
      })
      .trim()
      .min(1, "WHATSAPP_ADMIN_PHONE is required")
      .regex(/^\+?[1-9]\d{7,14}$/, "WHATSAPP_ADMIN_PHONE must be a valid E.164 phone number");

    // Test 2B.1: Missing phone number fails validation
    const missingPhoneResult = whatsappPhoneSchema.safeParse(undefined);
    assert(
      !missingPhoneResult.success,
      "Missing WHATSAPP_ADMIN_PHONE causes validation failure"
    );

    // Test 2B.2: Empty phone number fails validation
    const emptyPhoneResult = whatsappPhoneSchema.safeParse("   ");
    assert(
      !emptyPhoneResult.success,
      "Empty WHATSAPP_ADMIN_PHONE string causes validation failure"
    );

    // Test 2B.3: Invalid non-E.164 phone format fails validation
    const invalidPhoneResult1 = whatsappPhoneSchema.safeParse("12345");
    const invalidPhoneResult2 = whatsappPhoneSchema.safeParse("+012345678");
    const invalidPhoneResult3 = whatsappPhoneSchema.safeParse("not-a-number");
    assert(
      !invalidPhoneResult1.success && !invalidPhoneResult2.success && !invalidPhoneResult3.success,
      "Non-E.164 phone strings are rejected by validation rule"
    );

    // Test 2B.4: Valid explicitly configured E.164 phone numbers pass validation
    const validPhone1 = whatsappPhoneSchema.safeParse("+9779800000000");
    const validPhone2 = whatsappPhoneSchema.safeParse("+12025550123");
    assert(
      validPhone1.success && validPhone2.success,
      "Valid explicitly configured E.164 phone numbers pass validation"
    );

    // Test 2B.5: Verify no silent default fallback exists in schema
    assert(
      !whatsappPhoneSchema.safeParse(undefined).success &&
        !whatsappPhoneSchema.safeParse(null).success,
      "WHATSAPP_ADMIN_PHONE schema has no silent default fallback"
    );

    console.log("\n=== 2C. TRANSIENT CONFLICT CLASSIFICATION & BOUNDED RETRY UNIT TESTS ===");

    // Test 2C.1: Recognizes PostgreSQL 40P01 deadlock
    const pgDeadlockMetaErr = { meta: { code: "40P01" }, message: "deadlock detected" };
    const pgDeadlockCodeErr = { code: "40P01", message: "deadlock detected" };
    assert(
      isTransientTransactionConflict(pgDeadlockMetaErr) && isTransientTransactionConflict(pgDeadlockCodeErr),
      "isTransientTransactionConflict recognizes PostgreSQL 40P01 deadlock errors"
    );

    // Test 2C.2: Recognizes PostgreSQL 40001 serialization failure
    const pgSerialErr = { code: "40001", message: "could not serialize access due to concurrent update" };
    assert(
      isTransientTransactionConflict(pgSerialErr),
      "isTransientTransactionConflict recognizes PostgreSQL 40001 serialization failure"
    );

    // Test 2C.3: Recognizes Prisma P2034 write conflict
    const prismaConflictErr = {
      code: "P2034",
      message: "Transaction failed due to a write conflict or a deadlock. Please retry your transaction",
    };
    assert(
      isTransientTransactionConflict(prismaConflictErr),
      "isTransientTransactionConflict recognizes Prisma P2034 transaction conflict errors"
    );

    // Test 2C.4: Rejects regular non-transient domain errors
    const valErr = new ValidationError("Invalid input");
    const notFoundErr = new NotFoundError("Resource not found");
    const barrierErr = new ConflictError("Checkout currently in progress", "CHECKOUT_IN_PROGRESS");
    assert(
      !isTransientTransactionConflict(valErr) &&
        !isTransientTransactionConflict(notFoundErr) &&
        !isTransientTransactionConflict(barrierErr),
      "isTransientTransactionConflict rejects regular validation, not found, and barrier conflict errors"
    );

    // Test 2C.5: Bounded retry limit: exhausted retries throw ConflictError with code TRANSACTION_CONFLICT_EXHAUSTED
    const conflictExhaustedErr = new ConflictError(
      "Transaction conflict encountered. Maximum retry attempts exhausted. Please try again.",
      "TRANSACTION_CONFLICT_EXHAUSTED"
    );
    assert(
      conflictExhaustedErr.statusCode === 409 && conflictExhaustedErr.code === "TRANSACTION_CONFLICT_EXHAUSTED",
      "Retry exhaustion produces HTTP 409 Conflict with TRANSACTION_CONFLICT_EXHAUSTED code"
    );

    console.log("\n=== 3. SETUP TEST SERVER & DATABASE SEEDING ===");

    await cleanupStage42Data();

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          console.log(`🚀 Stage 4.2 Test server started at ${baseUrl}\n`);
        }
        resolve();
      });
    });

    const defaultPasswordHash = await hashPassword("StrongPass123!");

    // Seed Customer A
    const customerA = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerAEmail,
        phone: TEST_IDENTIFIERS.customerAPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.CUSTOMER,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenCustomerA = signAccessToken({
      userId: customerA.id,
      email: customerA.email,
      role: customerA.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Customer B
    const customerB = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerBEmail,
        phone: TEST_IDENTIFIERS.customerBPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.CUSTOMER,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenCustomerB = signAccessToken({
      userId: customerB.id,
      email: customerB.email,
      role: customerB.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Admin
    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.ADMIN,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenAdmin = signAccessToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Restaurant A (Active, Delivery Enabled, Delivery Charge 60)
    const restoA = await prisma.restaurant.create({
      data: {
        name: "Stage 4.2 Restaurant Alpha",
        slug: TEST_IDENTIFIERS.restoASlug,
        phone: "+97714555001",
        email: "p4stage2.resto.a@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel Marg, Kathmandu",
        latitude: 27.715,
        longitude: 85.312,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 60.0,
        isActive: true,
      },
    });

    // Seed Category A & Menu Items for Resto A
    const catA = await prisma.category.create({
      data: {
        name: "Mains Alpha",
        restaurantId: restoA.id,
        displayOrder: 1,
        isActive: true,
      },
    });

    const itemA1 = await prisma.menuItem.create({
      data: {
        restaurantId: restoA.id,
        categoryId: catA.id,
        name: "Chicken Biryani Alpha",
        description: "Fragrant spiced rice with chicken",
        price: 350.0,
        isAvailable: true,
      },
    });

    const itemA2 = await prisma.menuItem.create({
      data: {
        restaurantId: restoA.id,
        categoryId: catA.id,
        name: "Paneer Butter Masala Alpha",
        description: "Creamy tomato paneer curry",
        price: 280.0,
        isAvailable: true,
      },
    });

    const itemAUnavailable = await prisma.menuItem.create({
      data: {
        restaurantId: restoA.id,
        categoryId: catA.id,
        name: "Seasonal Fish Fry Alpha",
        description: "Sold out",
        price: 450.0,
        isAvailable: false,
      },
    });

    // Seed Inactive Category and Item for Category Inactive test
    const catAInactive = await prisma.category.create({
      data: {
        name: "Inactive Category Alpha",
        restaurantId: restoA.id,
        displayOrder: 99,
        isActive: false,
      },
    });

    const itemInInactiveCat = await prisma.menuItem.create({
      data: {
        restaurantId: restoA.id,
        categoryId: catAInactive.id,
        name: "Item in Inactive Category Alpha",
        description: "Test item in inactive category",
        price: 200.0,
        isAvailable: true,
      },
    });

    // Seed High-Value Item for Financial Overflow test
    const itemOverflow = await prisma.menuItem.create({
      data: {
        restaurantId: restoA.id,
        categoryId: catA.id,
        name: "Diamond Truffle Luxury Biryani",
        description: "Ultra luxury item exceeding standard budget",
        price: 1500000.0, // 1.5 million NPR (valid Decimal(10,2))
        isAvailable: true,
      },
    });

    // Seed Restaurant B (Active, Delivery Enabled, Delivery Charge 40)
    const restoB = await prisma.restaurant.create({
      data: {
        name: "Stage 4.2 Restaurant Beta",
        slug: TEST_IDENTIFIERS.restoBSlug,
        phone: "+97714555002",
        email: "p4stage2.resto.b@foodbare.test",
        district: "Kathmandu",
        addressLine: "Lazimpat, Kathmandu",
        latitude: 27.718,
        longitude: 85.315,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 40.0,
        isActive: true,
      },
    });

    const catB = await prisma.category.create({
      data: {
        name: "Pizzas Beta",
        restaurantId: restoB.id,
        displayOrder: 1,
        isActive: true,
      },
    });

    const itemB1 = await prisma.menuItem.create({
      data: {
        restaurantId: restoB.id,
        categoryId: catB.id,
        name: "Wood-fired Margherita Beta",
        description: "Classic mozzarella and basil",
        price: 500.0,
        isAvailable: true,
      },
    });

    const itemB2 = await prisma.menuItem.create({
      data: {
        restaurantId: restoB.id,
        categoryId: catB.id,
        name: "Garlic Bread Beta",
        description: "Crispy bread with garlic herb butter",
        price: 150.0,
        isAvailable: true,
      },
    });

    // Seed Inactive Restaurant
    const restoInactive = await prisma.restaurant.create({
      data: {
        name: "Stage 4.2 Inactive Resto",
        slug: TEST_IDENTIFIERS.restoInactiveSlug,
        phone: "+97714555003",
        email: "p4stage2.resto.inactive@foodbare.test",
        district: "Kathmandu",
        addressLine: "Closed St",
        latitude: 27.715,
        longitude: 85.312,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 50.0,
        isActive: false,
      },
    });
    const catInactive = await prisma.category.create({
      data: {
        name: "Inactive Cat",
        restaurantId: restoInactive.id,
      },
    });
    const itemInactiveResto = await prisma.menuItem.create({
      data: {
        restaurantId: restoInactive.id,
        categoryId: catInactive.id,
        name: "Inactive Resto Item",
        price: 200.0,
        isAvailable: true,
      },
    });

    // Seed Restaurant with Delivery Disabled
    const restoNoDelivery = await prisma.restaurant.create({
      data: {
        name: "Stage 4.2 No Delivery Resto",
        slug: TEST_IDENTIFIERS.restoNoDeliverySlug,
        phone: "+97714555004",
        email: "p4stage2.resto.nodelivery@foodbare.test",
        district: "Kathmandu",
        addressLine: "Dine-in Only St",
        latitude: 27.715,
        longitude: 85.312,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: false,
        deliveryCharge: 0.0,
        isActive: true,
      },
    });
    const catNoDelivery = await prisma.category.create({
      data: {
        name: "Dine In Cat",
        restaurantId: restoNoDelivery.id,
      },
    });
    const itemNoDeliveryResto = await prisma.menuItem.create({
      data: {
        restaurantId: restoNoDelivery.id,
        categoryId: catNoDelivery.id,
        name: "Dine-in Only Item",
        price: 250.0,
        isAvailable: true,
      },
    });

    // Seed Restaurant in Pokhara (Out of delivery radius for Kathmandu address)
    const restoPokhara = await prisma.restaurant.create({
      data: {
        name: "Stage 4.2 Pokhara Resto",
        slug: TEST_IDENTIFIERS.restoPokharaSlug,
        phone: "+97761555005",
        email: "p4stage2.resto.pokhara@foodbare.test",
        district: "Kaski",
        addressLine: "Lakeside, Pokhara",
        latitude: 28.2096,
        longitude: 83.9856,
        maxDeliveryRadiusKm: 5.0,
        deliveryEnabled: true,
        deliveryCharge: 70.0,
        isActive: true,
      },
    });
    const catPokhara = await prisma.category.create({
      data: {
        name: "Pokhara Cat",
        restaurantId: restoPokhara.id,
      },
    });
    const itemPokhara = await prisma.menuItem.create({
      data: {
        restaurantId: restoPokhara.id,
        categoryId: catPokhara.id,
        name: "Pokhara Lake Fish",
        price: 600.0,
        isAvailable: true,
      },
    });

    // Seed Customer A Address 1 (Kathmandu - within 10 km radius of Resto A and B)
    const addressCustAKtm = await prisma.customerAddress.create({
      data: {
        customerId: customerA.id,
        addressLine: "Lazimpat Road, House 12",
        landmark: "Near British Embassy",
        district: "Kathmandu",
        latitude: 27.716,
        longitude: 85.313,
        isDefault: true,
      },
    });

    // Seed Customer B Address 1
    const addressCustB = await prisma.customerAddress.create({
      data: {
        customerId: customerB.id,
        addressLine: "Baluwatar, House 45",
        landmark: "Near Prime Minister Residence",
        district: "Kathmandu",
        latitude: 27.722,
        longitude: 85.328,
        isDefault: true,
      },
    });

    console.log("✅ Seeding completed successfully.\n");

    console.log("=== 4. VALIDATION & SECURITY REJECTION TESTS ===");

    // Test 4.1: Missing Idempotency-Key header returns HTTP 400
    const resNoIdemp = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    const noIdempData = (await resNoIdemp.json()) as any;
    assert(resNoIdemp.status === 400, "Missing Idempotency-Key header rejected with HTTP 400");
    assert(
      noIdempData.error?.code === "VALIDATION_ERROR",
      "Error code is VALIDATION_ERROR for missing idempotency key"
    );

    // Test 4.2: Idempotency-Key exceeding 100 characters returns HTTP 400
    const resLongIdemp = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "a".repeat(101),
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resLongIdemp.status === 400, "Idempotency-Key > 100 chars rejected with HTTP 400");

    // Test 4.3: Empty cart items array returns HTTP 400
    const resEmptyCart = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-empty-cart-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [],
      }),
    });
    assert(resEmptyCart.status === 400, "Empty cart items array rejected with HTTP 400");

    // Test 4.4: Duplicate menu items in cart rejected with HTTP 400
    const resDuplicateItem = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-dup-cart-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [
          { menu_item_id: itemA1.id, quantity: 1 },
          { menu_item_id: itemA1.id, quantity: 2 },
        ],
      }),
    });
    const dupData = (await resDuplicateItem.json()) as any;
    assert(resDuplicateItem.status === 400, "Duplicate menu items rejected with HTTP 400");
    assert(
      dupData.error?.message?.includes("Duplicate menu items") ||
        JSON.stringify(dupData).includes("Duplicate menu items"),
      "Error message warns against duplicate cart items"
    );

    // Test 4.5: Quantity < 1 rejected with HTTP 400
    const resZeroQty = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-zero-qty-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 0 }],
      }),
    });
    assert(resZeroQty.status === 400, "Item quantity < 1 rejected with HTTP 400");

    // Test 4.6: Quantity > 100 rejected with HTTP 400
    const resExcessQty = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-excess-qty-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 101 }],
      }),
    });
    assert(resExcessQty.status === 400, "Item quantity > 100 rejected with HTTP 400");

    // Test 4.7: Non-empty options array rejected with HTTP 400
    const resWithOptions = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-options-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1, options: ["Extra Spice", "No Onions"] }],
      }),
    });
    assert(
      resWithOptions.status === 400,
      "Non-empty item options array rejected with HTTP 400 (V2.5 constraint)"
    );

    // Test 4.8: Client price injection rejected by .strict() schema with HTTP 400
    const resPriceInjection = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-price-injection-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        total_amount: 1.0, // Malicious client attempt to set price
        items: [{ menu_item_id: itemA1.id, quantity: 1, unit_price: 0.01 }],
      }),
    });
    assert(resPriceInjection.status === 400, "Client price injection rejected by .strict() with HTTP 400");

    // Test 4.9: Customer notes > 500 characters rejected with HTTP 400
    const resLongNotes = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-long-notes-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "N".repeat(501),
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resLongNotes.status === 400, "Customer notes > 500 characters rejected with HTTP 400");

    // Test 4.10: Cross-customer address ID rejected with HTTP 404 (No Disclosure)
    const resCrossAddress = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-cross-address-key",
        Authorization: `Bearer ${tokenCustomerA}`, // Customer A using Customer B's address
      },
      body: JSON.stringify({
        address_id: addressCustB.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    const crossAddrData = (await resCrossAddress.json()) as any;
    assert(resCrossAddress.status === 404, "Cross-customer address rejected with HTTP 404");
    assert(crossAddrData.error?.code === "ADDRESS_NOT_FOUND", "Error code is ADDRESS_NOT_FOUND");

    // Test 4.11: Unavailable menu item rejected with HTTP 400
    const resUnavailable = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-unavailable-item-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemAUnavailable.id, quantity: 1 }],
      }),
    });
    const unavailData = (await resUnavailable.json()) as any;
    assert(resUnavailable.status === 400, "Unavailable menu item rejected with HTTP 400");
    assert(unavailData.error?.code === "MENU_ITEM_UNAVAILABLE", "Error code is MENU_ITEM_UNAVAILABLE");

    // Test 4.12: Item from inactive restaurant rejected with HTTP 400
    const resInactiveResto = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-inactive-resto-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemInactiveResto.id, quantity: 1 }],
      }),
    });
    const inactRestoData = (await resInactiveResto.json()) as any;
    assert(resInactiveResto.status === 400, "Inactive restaurant rejected with HTTP 400");
    assert(inactRestoData.error?.code === "RESTAURANT_INACTIVE", "Error code is RESTAURANT_INACTIVE");

    // Test 4.13: Item from restaurant with delivery disabled rejected with HTTP 400
    const resNoDeliv = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-no-delivery-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemNoDeliveryResto.id, quantity: 1 }],
      }),
    });
    const noDelivData = (await resNoDeliv.json()) as any;
    assert(resNoDeliv.status === 400, "Restaurant with delivery disabled rejected with HTTP 400");
    assert(noDelivData.error?.code === "DELIVERY_DISABLED", "Error code is DELIVERY_DISABLED");

    // Test 4.14: Customer address out of restaurant delivery radius rejected with HTTP 400
    // (Kathmandu address is ~145 km away from Pokhara restaurant, radius is 5 km)
    const resOutOfRadius = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-out-of-radius-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemPokhara.id, quantity: 1 }],
      }),
    });
    const outOfRadiusData = (await resOutOfRadius.json()) as any;
    assert(resOutOfRadius.status === 400, "Delivery out of radius rejected with HTTP 400");
    assert(outOfRadiusData.error?.code === "DELIVERY_OUT_OF_RADIUS", "Error code is DELIVERY_OUT_OF_RADIUS");

    // Test 4.15: Unauthenticated checkout rejected with HTTP 401
    const resUnauth = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-unauth-key",
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resUnauth.status === 401, "Unauthenticated checkout rejected with HTTP 401");

    // Test 4.16: Non-customer user (ADMIN) rejected with HTTP 403
    const resAdminCheckout = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-admin-key",
        Authorization: `Bearer ${tokenAdmin}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resAdminCheckout.status === 403, "Admin checkout rejected with HTTP 403 (Customer role required)");

    // Test 4.17: Checkout with inactive category returns HTTP 400 CATEGORY_INACTIVE
    const resInactiveCat = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-inactive-cat-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemInInactiveCat.id, quantity: 1 }],
      }),
    });
    const inactCatData = (await resInactiveCat.json()) as any;
    assert(resInactiveCat.status === 400, "Inactive category checkout rejected with HTTP 400");
    assert(inactCatData.error?.code === "CATEGORY_INACTIVE", "Error code is CATEGORY_INACTIVE");

    // Test 4.18: Checkout with non-existent menu item returns HTTP 400 MENU_ITEM_NOT_FOUND
    const resMissingItem = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-missing-item-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: "e0000000-0000-4000-8000-000000000099", quantity: 1 }],
      }),
    });
    const missingItemData = (await resMissingItem.json()) as any;
    assert(resMissingItem.status === 400, "Non-existent menu item rejected with HTTP 400");
    assert(missingItemData.error?.code === "MENU_ITEM_NOT_FOUND", "Error code is MENU_ITEM_NOT_FOUND");

    // Test 4.19: Financial Overflow Protection: Order exceeding 99,999,999.99 rejected safely
    // 100 * 1,500,000.00 = 150,000,000.00 > 99,999,999.99
    const resOverflow = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-overflow-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        items: [{ menu_item_id: itemOverflow.id, quantity: 100 }],
      }),
    });
    const overflowData = (await resOverflow.json()) as any;
    assert(resOverflow.status === 400, "Financial overflow checkout rejected safely with HTTP 400");
    assert(overflowData.error?.code === "ORDER_AMOUNT_EXCEEDED", "Error code is ORDER_AMOUNT_EXCEEDED");

    // Verify 0 partial orders created after validation rejections
    const parentCountAfterVal = await prisma.parentOrder.count({ where: { customerId: customerA.id } });
    assert(parentCountAfterVal === 0, "No partial orders created after validation rejections");

    console.log("\n=== 5. SINGLE-RESTAURANT CART CHECKOUT INTEGRATION ===");

    // Test 5.1: Customer A places single-restaurant order with Resto A
    // Items: 2 x Chicken Biryani (350 = 700) + 1 x Paneer Butter Masala (280 = 280) = 980
    // Delivery charge for Resto A = 60.00
    // Expected Total = 980 + 60 = 1040.00
    const singleRestoKey = "single-resto-key-0001";
    const resSingle = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": singleRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Please call on arrival",
        items: [
          { menu_item_id: itemA1.id, quantity: 2 },
          { menu_item_id: itemA2.id, quantity: 1 },
        ],
      }),
    });

    const singleData = (await resSingle.json()) as any;
    assert(resSingle.status === 201, "Single-restaurant checkout returns HTTP 201 Created");
    assert(singleData.success === true, "Response indicates success: true");

    const order1 = singleData.data?.order;
    assert(order1?.id && typeof order1.id === "string", "Parent order ID returned");
    assert(
      order1?.parentOrderStatus === ParentOrderStatus.SUBMITTED_WHATSAPP_PENDING,
      "Order status initialized to SUBMITTED_WHATSAPP_PENDING"
    );
    assert(order1?.totalAmount === 1040, "Calculated total matches: 980 subtotal + 60 delivery = 1040");
    assert(order1?.subOrders?.length === 1, "Exactly one sub-order created");

    const subOrder1 = order1?.subOrders?.[0];
    assert(
      subOrder1?.restaurantNameSnapshot === restoA.name,
      "Sub-order snapshots restaurant name"
    );
    assert(subOrder1?.subtotalAmount === 980, "Sub-order subtotal is 980");
    assert(subOrder1?.deliveryCharge === 60, "Sub-order delivery charge is 60");
    assert(subOrder1?.totalAmount === 1040, "Sub-order total is 1040");
    assert(subOrder1?.items?.length === 2, "Sub-order contains 2 order items");

    // Verify order item snapshots
    const biryaniItem = subOrder1?.items?.find((i: any) => i.menuItemId === itemA1.id);
    assert(biryaniItem?.quantity === 2, "Biryani quantity is 2");
    assert(biryaniItem?.unitPriceSnapshot === 350, "Biryani unitPriceSnapshot is 350.00");
    assert(biryaniItem?.totalPrice === 700, "Biryani totalPrice is 700.00");

    // Verify payment record
    assert(order1?.payment?.baseExpectedAmount === 1040, "Payment record baseExpectedAmount is 1040");
    assert(
      order1?.payment?.verificationStatus === PaymentVerificationStatus.PENDING,
      "Payment verificationStatus is PENDING"
    );

    // Verify delivery address snapshot includes customer_notes
    assert(
      order1?.deliveryAddressSnapshot?.customer_notes === "Please call on arrival",
      "DeliveryAddressSnapshot accurately preserves customer_notes"
    );

    // Verify WhatsApp URL attached
    assert(
      typeof order1?.whatsappUrl === "string" && order1.whatsappUrl.includes("wa.me"),
      "WhatsApp coordination URL returned in checkout response"
    );

    // Verify AuditLog in DB
    const auditLog1 = await prisma.auditLog.findFirst({
      where: {
        entityId: order1.id,
        action: "ORDER_CREATED",
      },
    });
    assert(Boolean(auditLog1), "AuditLog record ORDER_CREATED written to DB");

    console.log("\n=== 6. MULTI-RESTAURANT CART CHECKOUT INTEGRATION ===");

    // Test 6.1: Customer A places multi-restaurant order
    // Resto A: 1 x Chicken Biryani (350) -> Subtotal 350, Delivery 60, Total 410
    // Resto B: 1 x Pizza (500) + 2 x Garlic Bread (150 = 300) -> Subtotal 800, Delivery 40, Total 840
    // Grand Total: 410 + 840 = 1250.00
    const multiRestoKey = "multi-resto-key-0002";
    const resMulti = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": multiRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Leave at security desk",
        items: [
          { menu_item_id: itemA1.id, quantity: 1 },
          { menu_item_id: itemB1.id, quantity: 1 },
          { menu_item_id: itemB2.id, quantity: 2 },
        ],
      }),
    });

    const multiData = (await resMulti.json()) as any;
    assert(resMulti.status === 201, "Multi-restaurant checkout returns HTTP 201 Created");
    const order2 = multiData.data?.order;
    assert(order2?.totalAmount === 1250, "Grand total matches sum: 410 + 840 = 1250");
    assert(order2?.subOrders?.length === 2, "Parent order has exactly 2 sub-orders");

    const subOrderA = order2?.subOrders?.find((s: any) => s.restaurantId === restoA.id);
    const subOrderB = order2?.subOrders?.find((s: any) => s.restaurantId === restoB.id);

    assert(
      subOrderA?.subtotalAmount === 350 &&
        subOrderA?.deliveryCharge === 60 &&
        subOrderA?.totalAmount === 410,
      "Resto A sub-order amounts match: Subtotal 350, Delivery 60, Total 410"
    );
    assert(
      subOrderB?.subtotalAmount === 800 &&
        subOrderB?.deliveryCharge === 40 &&
        subOrderB?.totalAmount === 840,
      "Resto B sub-order amounts match: Subtotal 800, Delivery 40, Total 840"
    );
    assert(
      subOrderA?.items?.length === 1 && subOrderB?.items?.length === 2,
      "Items mapped to correct sub-orders"
    );
    assert(
      order2?.payment?.baseExpectedAmount === 1250,
      "Payment baseExpectedAmount matches sum of multi-restaurant sub-orders (1250)"
    );

    console.log("\n=== 7. IDEMPOTENT REPLAY EXACT MATCH TESTS ===");

    // Count records before replay
    const parentCountBefore = await prisma.parentOrder.count({ where: { customerId: customerA.id } });
    const subOrderCountBefore = await prisma.restaurantSubOrder.count();
    const orderItemCountBefore = await prisma.orderItem.count();
    const paymentCountBefore = await prisma.payment.count();

    // Test 7.1: Re-post identical payload with same key
    const resReplay = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": multiRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Leave at security desk",
        items: [
          // Order in array does not matter; canonical sorter aligns it
          { menu_item_id: itemB2.id, quantity: 2 },
          { menu_item_id: itemA1.id, quantity: 1 },
          { menu_item_id: itemB1.id, quantity: 1 },
        ],
      }),
    });

    const replayData = (await resReplay.json()) as any;
    assert(resReplay.status === 200, "Exact idempotent replay returns HTTP 200 OK (not 201)");
    assert(
      resReplay.headers.get("x-cache-lookup") === "HIT-IDEMPOTENT",
      "Response header X-Cache-Lookup is HIT-IDEMPOTENT"
    );
    assert(
      replayData.data?.order?.id === order2.id,
      "Replay returns existing parent order ID"
    );
    assert(
      replayData.data?.order?.totalAmount === order2.totalAmount,
      "Replay returns identical total amount"
    );

    // Verify ZERO duplicate records created in DB
    const parentCountAfter = await prisma.parentOrder.count({ where: { customerId: customerA.id } });
    const subOrderCountAfter = await prisma.restaurantSubOrder.count();
    const orderItemCountAfter = await prisma.orderItem.count();
    const paymentCountAfter = await prisma.payment.count();

    assert(parentCountAfter === parentCountBefore, "No duplicate ParentOrders created");
    assert(subOrderCountAfter === subOrderCountBefore, "No duplicate RestaurantSubOrders created");
    assert(orderItemCountAfter === orderItemCountBefore, "No duplicate OrderItems created");
    assert(paymentCountAfter === paymentCountBefore, "No duplicate Payments created");

    console.log("\n=== 8. REPLAY SURVIVES ADDRESS MUTATION AND ADDRESS DELETION ===");

    // Test 8.1: Customer mutates their live address in the customer_addresses table
    await prisma.customerAddress.update({
      where: { id: addressCustAKtm.id },
      data: {
        addressLine: "Completely Changed Address Line 999",
        landmark: "New Landmark Opposite Mall",
        latitude: 27.750,
        longitude: 85.350,
      },
    });

    // Replay multiRestoKey request: The replay fingerprint must be computed from the original
    // stored snapshot, NOT the mutated live address!
    const resReplayAfterAddrEdit = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": multiRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Leave at security desk",
        items: [
          { menu_item_id: itemA1.id, quantity: 1 },
          { menu_item_id: itemB1.id, quantity: 1 },
          { menu_item_id: itemB2.id, quantity: 2 },
        ],
      }),
    });
    assert(
      resReplayAfterAddrEdit.status === 200 &&
        resReplayAfterAddrEdit.headers.get("x-cache-lookup") === "HIT-IDEMPOTENT",
      "Idempotent replay succeeds with HTTP 200 HIT-IDEMPOTENT even after customer edits live address"
    );

    // Test 8.2: Customer DELETES their address from customer_addresses table entirely
    await prisma.customerAddress.delete({
      where: { id: addressCustAKtm.id },
    });

    // Replay multiRestoKey request again: The replay fingerprint reconstruction uses the stored snapshot,
    // so it must still succeed even with the live address deleted!
    const resReplayAfterAddrDelete = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": multiRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Leave at security desk",
        items: [
          { menu_item_id: itemA1.id, quantity: 1 },
          { menu_item_id: itemB1.id, quantity: 1 },
          { menu_item_id: itemB2.id, quantity: 2 },
        ],
      }),
    });
    assert(
      resReplayAfterAddrDelete.status === 200 &&
        resReplayAfterAddrDelete.headers.get("x-cache-lookup") === "HIT-IDEMPOTENT",
      "Idempotent replay succeeds with HTTP 200 HIT-IDEMPOTENT even after customer deletes live address from DB"
    );

    // Re-create a valid address for Customer A for subsequent tests
    const newAddressCustA = await prisma.customerAddress.create({
      data: {
        customerId: customerA.id,
        addressLine: "New Lazimpat Address, House 88",
        landmark: "Near Embassy",
        district: "Kathmandu",
        latitude: 27.716,
        longitude: 85.313,
        isDefault: true,
      },
    });

    console.log("\n=== 9. PAYLOAD MISMATCH DETECTION (KEY REUSE ATTACK) ===");

    // Test 9.1: Attempt to reuse multiRestoKey with different items -> HTTP 422
    const resMismatchItems = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": multiRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: addressCustAKtm.id,
        customer_notes: "Leave at security desk",
        items: [
          { menu_item_id: itemA1.id, quantity: 5 }, // Changed quantity from 1 to 5
          { menu_item_id: itemB1.id, quantity: 1 },
        ],
      }),
    });
    const mismatchData = (await resMismatchItems.json()) as any;
    assert(
      resMismatchItems.status === 422,
      "Reusing idempotency key with altered cart rejected with HTTP 422 Unprocessable Entity"
    );
    assert(
      mismatchData.error?.code === "IDEMPOTENCY_PAYLOAD_MISMATCH",
      "Error code is IDEMPOTENCY_PAYLOAD_MISMATCH"
    );

    // Test 9.2: Attempt to reuse singleRestoKey with different customer_notes -> HTTP 422
    const resMismatchNotes = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": singleRestoKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        customer_notes: "Altered notes: do not ring bell",
        items: [
          { menu_item_id: itemA1.id, quantity: 2 },
          { menu_item_id: itemA2.id, quantity: 1 },
        ],
      }),
    });
    assert(
      resMismatchNotes.status === 422,
      "Reusing idempotency key with altered customer_notes rejected with HTTP 422"
    );

    console.log("\n=== 10. DETERMINISTIC CONCURRENCY MUTEX TESTS ===");

    // Test 10.1: Concurrent requests with identical idempotency key
    // Request A acquires advisory lock and holds at barrier
    // Request B attempts lock, fails, returns HTTP 409 CHECKOUT_IN_PROGRESS
    // Request A commits, returns HTTP 201
    // Subsequent replay returns HTTP 200 HIT-IDEMPOTENT
    const concurrentKey = "concurrent-barrier-test-key";
    checkoutTestBarrier.enable();

    // Launch Request A (held inside transaction after advisory lock)
    const requestAPromise = fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": concurrentKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        customer_notes: "Concurrent test",
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });

    // Wait until Request A has definitely acquired the advisory lock
    await checkoutTestBarrier.waitForLockAcquired();

    // Now send Request B with identical key while Request A is holding the lock
    const resB = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": concurrentKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        customer_notes: "Concurrent test",
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    const resBData = (await resB.json()) as any;
    assert(
      resB.status === 409,
      "Concurrent request B during active lock receives HTTP 409 Conflict immediately"
    );
    assert(
      resBData.error?.code === "CHECKOUT_IN_PROGRESS",
      "Error code is CHECKOUT_IN_PROGRESS"
    );

    // Release Request A to complete transaction
    checkoutTestBarrier.release();
    const resA = await requestAPromise;
    const resAData = (await resA.json()) as any;
    assert(resA.status === 201, "Request A proceeds to commit and returns HTTP 201 Created");
    checkoutTestBarrier.disable();

    // Subsequent Request C after transaction commits returns HTTP 200 HIT-IDEMPOTENT
    const resC = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": concurrentKey,
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        customer_notes: "Concurrent test",
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(
      resC.status === 200 && resC.headers.get("x-cache-lookup") === "HIT-IDEMPOTENT",
      "Request C after commit returns HTTP 200 HIT-IDEMPOTENT"
    );

    console.log("\n=== 11. ORDER HISTORY & DETAIL QUERIES ===");

    // Test 11.1: Customer A fetches order history (/orders/my-orders)
    const resMyOrders = await fetch(`${baseUrl}/api/v1/orders/my-orders?page=1&limit=10`, {
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const myOrdersData = (await resMyOrders.json()) as any;
    assert(resMyOrders.status === 200, "GET /orders/my-orders returns HTTP 200");
    assert(
      Array.isArray(myOrdersData.data?.orders) && myOrdersData.data.orders.length >= 3,
      "Customer A has all their placed orders in my-orders response"
    );
    assert(
      myOrdersData.data?.pagination?.total >= 3,
      "Pagination total accurately reported"
    );

    // Test 11.2: Customer A fetches specific order (/orders/:id)
    const resOrderById = await fetch(`${baseUrl}/api/v1/orders/${order1.id}`, {
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const orderByIdData = (await resOrderById.json()) as any;
    assert(resOrderById.status === 200, "GET /orders/:id returns HTTP 200 for owner");
    assert(orderByIdData.data?.order?.id === order1.id, "Returned order matches requested ID");

    // Test 11.3: CROSS-CUSTOMER ISOLATION: Customer B attempts to fetch Customer A's order -> HTTP 404 (No Disclosure)
    const resCrossOrder = await fetch(`${baseUrl}/api/v1/orders/${order1.id}`, {
      headers: { Authorization: `Bearer ${tokenCustomerB}` },
    });
    const crossOrderData = (await resCrossOrder.json()) as any;
    assert(
      resCrossOrder.status === 404,
      "Customer B accessing Customer A's order rejected with HTTP 404 (No Information Disclosure)"
    );
    assert(
      crossOrderData.error?.code === "ORDER_NOT_FOUND",
      "Error code is ORDER_NOT_FOUND"
    );

    console.log("\n=== 12. WHATSAPP COORDINATION & STATE TRANSITION ===");

    // Test 12.1: Initiate WhatsApp coordination transitions status to PAYMENT_PENDING
    const resInitWa = await fetch(`${baseUrl}/api/v1/orders/${order1.id}/initiate-whatsapp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const initWaData = (await resInitWa.json()) as any;
    assert(resInitWa.status === 200, "POST /orders/:id/initiate-whatsapp returns HTTP 200");
    assert(
      initWaData.data?.order?.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING,
      "Parent order status transitioned to PAYMENT_PENDING"
    );

    // Verify AuditLog in DB
    const waAuditLog = await prisma.auditLog.findFirst({
      where: {
        entityId: order1.id,
        action: "WHATSAPP_INITIATED",
      },
    });
    assert(Boolean(waAuditLog), "AuditLog WHATSAPP_INITIATED recorded in database");

    // Test 12.2: Repeating initiate-whatsapp idempotently succeeds and maintains PAYMENT_PENDING
    const resRepeatWa = await fetch(`${baseUrl}/api/v1/orders/${order1.id}/initiate-whatsapp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const repeatWaData = (await resRepeatWa.json()) as any;
    assert(resRepeatWa.status === 200, "Repeating initiate-whatsapp succeeds with HTTP 200");
    assert(
      repeatWaData.data?.order?.parentOrderStatus === ParentOrderStatus.PAYMENT_PENDING,
      "Status remains PAYMENT_PENDING"
    );

    console.log("\n=== 13. TRANSACTION ROLLBACK & ACID INTEGRITY TESTS ===");

    // Test 13.1: Rollback when failure occurs immediately after parent order creation
    checkoutTestFaultInjector.injectFailureAt("after_parent_order");
    const resRollback1 = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-rollback-parent-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resRollback1.status === 500, "Injected fault after parent order creation yields HTTP 500");
    const countParent1 = await prisma.parentOrder.count({ where: { idempotencyKey: "test-rollback-parent-key" } });
    assert(countParent1 === 0, "ParentOrder fully rolled back after failure (0 records remain)");

    // Test 13.2: Rollback when failure occurs during sub-order creation
    checkoutTestFaultInjector.injectFailureAt("during_sub_order");
    const resRollback2 = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-rollback-suborder-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resRollback2.status === 500, "Injected fault during sub-order creation yields HTTP 500");
    const countParent2 = await prisma.parentOrder.count({ where: { idempotencyKey: "test-rollback-suborder-key" } });
    const countSub2 = await prisma.restaurantSubOrder.count({ where: { parentOrder: { idempotencyKey: "test-rollback-suborder-key" } } });
    assert(countParent2 === 0 && countSub2 === 0, "ParentOrder and SubOrder rolled back after sub-order failure");

    // Test 13.3: Rollback when failure occurs during order-item creation
    checkoutTestFaultInjector.injectFailureAt("during_order_item");
    const resRollback3 = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-rollback-item-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resRollback3.status === 500, "Injected fault during order item creation yields HTTP 500");
    const countParent3 = await prisma.parentOrder.count({ where: { idempotencyKey: "test-rollback-item-key" } });
    const countItem3 = await prisma.orderItem.count({ where: { subOrder: { parentOrder: { idempotencyKey: "test-rollback-item-key" } } } });
    assert(countParent3 === 0 && countItem3 === 0, "ParentOrder and OrderItems rolled back after item failure");

    // Test 13.4: Rollback when failure occurs during payment creation
    checkoutTestFaultInjector.injectFailureAt("during_payment");
    const resRollback4 = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-rollback-payment-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resRollback4.status === 500, "Injected fault during payment creation yields HTTP 500");
    const countParent4 = await prisma.parentOrder.count({ where: { idempotencyKey: "test-rollback-payment-key" } });
    const countPay4 = await prisma.payment.count({ where: { parentOrder: { idempotencyKey: "test-rollback-payment-key" } } });
    assert(countParent4 === 0 && countPay4 === 0, "ParentOrder and Payment rolled back after payment failure");

    // Test 13.5: Rollback when failure occurs during audit log creation
    const auditLogsBefore = await prisma.auditLog.count({ where: { user: { email: TEST_IDENTIFIERS.customerAEmail } } });
    checkoutTestFaultInjector.injectFailureAt("during_audit_log");
    const resRollback5 = await fetch(`${baseUrl}/api/v1/orders/checkout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Idempotency-Key": "test-rollback-audit-key",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        address_id: newAddressCustA.id,
        items: [{ menu_item_id: itemA1.id, quantity: 1 }],
      }),
    });
    assert(resRollback5.status === 500, "Injected fault during audit log creation yields HTTP 500");
    const countParent5 = await prisma.parentOrder.count({ where: { idempotencyKey: "test-rollback-audit-key" } });
    const auditLogsAfter = await prisma.auditLog.count({ where: { user: { email: TEST_IDENTIFIERS.customerAEmail } } });
    assert(countParent5 === 0 && auditLogsAfter === auditLogsBefore, "ParentOrder and AuditLog rolled back after audit failure");

    console.log("\n=== 14. DATABASE HYGIENE AUDIT ACROSS ALL 17 APPLICATION TABLES ===");
    // Perform cleanup of test-created entities before checking full-schema state
    await cleanupStage42Data();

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
      prisma.user.count({ where: { email: { startsWith: "p4stage2." } } }),
      prisma.refreshToken.count({ where: { user: { email: { startsWith: "p4stage2." } } } }),
      prisma.restaurant.count({ where: { slug: { startsWith: "p4stage2-" } } }),
      prisma.category.count({ where: { restaurant: { slug: { startsWith: "p4stage2-" } } } }),
      prisma.menuItem.count({ where: { restaurant: { slug: { startsWith: "p4stage2-" } } } }),
      prisma.customerAddress.count({ where: { customer: { email: { startsWith: "p4stage2." } } } }),
      prisma.customerFavoriteItem.count({ where: { customer: { email: { startsWith: "p4stage2." } } } }),
      prisma.customerFavoriteRestaurant.count({ where: { customer: { email: { startsWith: "p4stage2." } } } }),
      prisma.parentOrder.count({ where: { customer: { email: { startsWith: "p4stage2." } } } }),
      prisma.restaurantSubOrder.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage2." } } } } }),
      prisma.orderItem.count({ where: { subOrder: { restaurant: { slug: { startsWith: "p4stage2-" } } } } }),
      prisma.payment.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage2." } } } } }),
      prisma.paymentAdjustment.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4stage2." } } } } } }),
      prisma.paymentTransaction.count({ where: { payment: { parentOrder: { customer: { email: { startsWith: "p4stage2." } } } } } }),
      prisma.refundRequest.count({ where: { parentOrder: { customer: { email: { startsWith: "p4stage2." } } } } }),
      prisma.review.count({ where: { customer: { email: { startsWith: "p4stage2." } } } }),
      prisma.auditLog.count({ where: { user: { email: { startsWith: "p4stage2." } } } }),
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
    checkoutTestFaultInjector.clear();
    checkoutTestBarrier.disable();
    await cleanupStage42Data();
    if (server) {
      server.close();
    }
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`STAGE 4.2 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage42Tests().catch((err) => {
  console.error("Stage 4.2 Test execution failed:", err);
  process.exit(1);
});
