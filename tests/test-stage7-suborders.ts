import { orderService } from "../src/modules/order/order.service.js";
import { restaurantSubOrdersQuerySchema } from "../src/modules/order/order.validation.js";
import { UserRole, SubOrderStatus, ParentOrderStatus } from "../src/generated/prisma/enums.js";
import { prisma } from "../src/config/database.js";
import { ForbiddenError, ValidationError } from "../src/utils/errors.js";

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

async function runStage7BackendTests() {
  console.log("================================================================");
  console.log("  FOODBARI STAGE 7: BACKEND SUB-ORDER LISTING API VERIFICATION  ");
  console.log("================================================================");

  const mockRestoA = "11111111-1111-1111-1111-111111111111";
  const mockRestoB = "22222222-2222-2222-2222-222222222222";

  // Test Users
  const customerUser = { id: "c1111111-1111-1111-1111-111111111111", role: UserRole.CUSTOMER };
  const adminUser = { id: "a1111111-1111-1111-1111-111111111111", role: UserRole.ADMIN };
  const ownerA = { id: "o1111111-1111-1111-1111-111111111111", role: UserRole.RESTAURANT_OWNER, restaurantId: mockRestoA };
  const managerA = { id: "m1111111-1111-1111-1111-111111111111", role: UserRole.RESTAURANT_MANAGER, restaurantId: mockRestoA };
  const unassignedOwner = { id: "u1111111-1111-1111-1111-111111111111", role: UserRole.RESTAURANT_OWNER, restaurantId: null };

  console.log("\n--- Criterion 1: Role-Based Authorization & Denial ---");

  // 1. Customer denied
  try {
    await orderService.listRestaurantSubOrders(customerUser, { page: 1, limit: 10 });
    assert(false, "Customer should be rejected");
  } catch (err: any) {
    assert(err instanceof ForbiddenError, "Customer denied with ForbiddenError");
    assert(err.message.includes("customer"), "Customer specific denial message");
  }

  // 2. Admin denied on restaurant listing endpoint (must use admin endpoints)
  try {
    await orderService.listRestaurantSubOrders(adminUser, { page: 1, limit: 10 });
    assert(false, "Admin should be rejected on restaurant endpoint");
  } catch (err: any) {
    assert(err instanceof ForbiddenError, "Admin denied with ForbiddenError");
    assert(err.message.includes("admin"), "Admin guidance to admin endpoints");
  }

  // 3. Unassigned staff denied
  try {
    await orderService.listRestaurantSubOrders(unassignedOwner, { page: 1, limit: 10 });
    assert(false, "Unassigned owner should be rejected");
  } catch (err: any) {
    assert(err instanceof ForbiddenError, "Unassigned staff denied with ForbiddenError");
    assert(err.code === "TENANT_NOT_ASSIGNED", "Error code is TENANT_NOT_ASSIGNED");
  }

  console.log("\n--- Criterion 2: Query Parameter Validation (Zod) ---");

  // Valid defaults
  const validDefault = restaurantSubOrdersQuerySchema.safeParse({});
  assert(validDefault.success, "Empty query parses with defaults");
  if (validDefault.success) {
    assert(validDefault.data.page === 1, "Default page is 1");
    assert(validDefault.data.limit === 20, "Default limit is 20");
    assert(validDefault.data.sort === "desc", "Default sort is desc");
    assert(validDefault.data.status === undefined, "Default status filter is undefined");
  }

  // Invalid page: 0 or negative
  const invalidPage = restaurantSubOrdersQuerySchema.safeParse({ page: 0 });
  assert(!invalidPage.success, "Page 0 rejected by schema");

  // Invalid limit: exceeds 50
  const invalidLimit = restaurantSubOrdersQuerySchema.safeParse({ limit: 51 });
  assert(!invalidLimit.success, "Limit > 50 rejected by schema");

  // Invalid status
  const invalidStatus = restaurantSubOrdersQuerySchema.safeParse({ status: "COOKING_FAST" });
  assert(!invalidStatus.success, "Unrecognized status enum rejected");

  // Invalid unexpected parameter (strict mode)
  const unexpectedParam = restaurantSubOrdersQuerySchema.safeParse({ maliciousParam: "drop_db" });
  assert(!unexpectedParam.success, "Unexpected query parameter rejected in strict mode");

  // Valid status
  const validStatus = restaurantSubOrdersQuerySchema.safeParse({
    status: SubOrderStatus.FORWARDED_TO_RESTAURANT,
    page: "2",
    limit: "15",
    sort: "asc",
  });
  assert(validStatus.success, "Valid explicit query parameters accepted");
  if (validStatus.success) {
    assert(validStatus.data.page === 2, "Coerced page string to number 2");
    assert(validStatus.data.limit === 15, "Coerced limit string to number 15");
    assert(validStatus.data.sort === "asc", "Sort asc parsed");
    assert(validStatus.data.status === SubOrderStatus.FORWARDED_TO_RESTAURANT, "Status enum parsed");
  }

  console.log("\n--- Criterion 3: Tenant Isolation & Service Execution (Mocked) ---");

  // Save original findMany and count
  const origFindMany = prisma.restaurantSubOrder.findMany;
  const origCount = prisma.restaurantSubOrder.count;

  let capturedWhere: any = null;
  let capturedOrderBy: any = null;
  let capturedSkip: number | null = null;
  let capturedTake: number | null = null;

  const mockSubOrdersData = [
    {
      id: "so-1111",
      parentOrderId: "po-1111",
      restaurantId: mockRestoA,
      restaurantNameSnapshot: "Restaurant Alpha",
      subOrderStatus: SubOrderStatus.FORWARDED_TO_RESTAURANT,
      subtotalAmount: 450.0,
      deliveryCharge: 50.0,
      totalAmount: 500.0,
      createdAt: new Date("2026-11-05T10:00:00Z"),
      updatedAt: new Date("2026-11-05T10:00:00Z"),
      orderItems: [
        {
          id: "oi-1",
          menuItemId: "mi-1",
          itemNameSnapshot: "Chicken Momo",
          unitPriceSnapshot: 250.0,
          quantity: 1,
          totalPrice: 250.0,
        },
        {
          id: "oi-2",
          menuItemId: "mi-2",
          itemNameSnapshot: "Buff Chowmein",
          unitPriceSnapshot: 200.0,
          quantity: 1,
          totalPrice: 200.0,
        },
      ],
      parentOrder: {
        id: "po-1111",
        parentOrderStatus: ParentOrderStatus.IN_FULFILLMENT,
        deliveryAddressSnapshot: {
          address_id: "addr-1",
          address_line: "Patan Dhoka, Lalitpur",
          landmark: "Near temple gate",
          district: "Lalitpur",
          latitude: 27.67,
          longitude: 85.32,
          customer_notes: "Make it extra spicy and pack chopsticks",
          snapshot_created_at: "2026-11-05T09:55:00Z",
        },
      },
    },
  ];

  try {
    // Intercept Prisma queries
    (prisma.restaurantSubOrder.findMany as any) = async (args: any) => {
      capturedWhere = args.where;
      capturedOrderBy = args.orderBy;
      capturedSkip = args.skip;
      capturedTake = args.take;
      return mockSubOrdersData;
    };

    (prisma.restaurantSubOrder.count as any) = async (args: any) => {
      return 1;
    };

    // Execute for Owner A
    const ownerResult = await orderService.listRestaurantSubOrders(ownerA, {
      page: 1,
      limit: 10,
      status: SubOrderStatus.FORWARDED_TO_RESTAURANT,
      sort: "desc",
    });

    assert(capturedWhere.restaurantId === mockRestoA, "Query strictly filtered by authenticated restaurantId");
    assert(capturedWhere.subOrderStatus === SubOrderStatus.FORWARDED_TO_RESTAURANT, "Status filter properly passed to query");
    assert(capturedTake === 10, "Take matches limit 10");
    assert(capturedSkip === 0, "Skip matches page 1 (0)");
    assert(ownerResult.subOrders.length === 1, "Returns 1 sub-order");
    assert(ownerResult.total === 1, "Total is 1");
    assert(ownerResult.totalPages === 1, "TotalPages is 1");

    const order0 = ownerResult.subOrders[0];
    assert(order0.id === "so-1111", "Sub-order ID correctly returned");
    assert(order0.restaurantId === mockRestoA, "Sub-order belongs to tenant");
    assert(order0.items?.length === 2, "Items array preserved with 2 dishes");
    assert(order0.items?.[0].itemNameSnapshot === "Chicken Momo", "Dish name snapshot preserved");
    assert(order0.parentOrderStatus === ParentOrderStatus.IN_FULFILLMENT, "Parent order status context included");
    assert(order0.customerNotes === "Make it extra spicy and pack chopsticks", "Customer kitchen notes included");
    assert(order0.deliveryAddress?.district === "Lalitpur", "Delivery district included");
    assert(order0.deliveryAddress?.addressLine === "Patan Dhoka, Lalitpur", "Delivery address line included");

    // Security check: Verify NO customer PII leakage
    assert((order0 as any).passwordHash === undefined, "Never exposes passwordHash");
    assert((order0 as any).customerEmail === undefined, "Never exposes customer email");
    assert((order0 as any).customerId === undefined, "Never exposes customer database ID");

    // Execute for Manager A (must also succeed)
    const managerResult = await orderService.listRestaurantSubOrders(managerA, { page: 1, limit: 10 });
    assert(managerResult.subOrders.length === 1, "Restaurant manager granted access to own restaurant orders");

    console.log("\n--- Criterion 4: Pagination & Empty Results ---");

    // Test Empty results
    (prisma.restaurantSubOrder.findMany as any) = async () => [];
    (prisma.restaurantSubOrder.count as any) = async () => 0;

    const emptyResult = await orderService.listRestaurantSubOrders(ownerA, { page: 1, limit: 20 });
    assert(Array.isArray(emptyResult.subOrders), "Empty result returns array");
    assert(emptyResult.subOrders.length === 0, "Empty subOrders length is 0");
    assert(emptyResult.total === 0, "Empty total is 0");
    assert(emptyResult.totalPages === 0, "Empty totalPages is 0");

    // Test Page Calculation
    (prisma.restaurantSubOrder.count as any) = async () => 45;
    const paginatedResult = await orderService.listRestaurantSubOrders(ownerA, { page: 3, limit: 10 });
    assert(paginatedResult.totalPages === 5, "TotalPages correctly computed (45 items / 10 = 5 pages)");
    assert(paginatedResult.page === 3, "Page echoed as 3");
    assert(paginatedResult.limit === 10, "Limit echoed as 10");

  } finally {
    // Restore original Prisma methods
    prisma.restaurantSubOrder.findMany = origFindMany;
    prisma.restaurantSubOrder.count = origCount;
  }

  console.log("\n================================================================");
  console.log(`STAGE 7 BACKEND TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log("================================================================\n");

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage7BackendTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});

