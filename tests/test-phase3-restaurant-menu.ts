import http from "node:http";
import { app } from "../src/app.js";
import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { hashPassword } from "../src/utils/password.js";
import { signAccessToken } from "../src/utils/token.js";

let server: http.Server;
let baseUrl: string;

const TEST_PREFIX = "p3_test_";

const TEST_IDENTIFIERS = {
  adminEmail: "p3.admin@foodbare.test",
  adminPhone: "+9779811111111",
  customerEmail: "p3.customer@foodbare.test",
  customerPhone: "+9779822222222",
  restASlug: "p3-restaurant-alpha",
  restAEmail: "p3.alpha@foodbare.test",
  restBSlug: "p3-restaurant-beta",
  restBEmail: "p3.beta@foodbare.test",
  inactiveSlug: "p3-restaurant-inactive",
  inactiveEmail: "p3.inactive@foodbare.test",
};

async function cleanupPhase3Data() {
  console.log("\n🧹 Running database cleanup for Phase 3 entities...");
  try {
    // 1. Delete audit logs created during test
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { user: { email: { startsWith: "p3." } } },
          { entityName: { in: ["Restaurant", "Category", "MenuItem", "User"] } },
        ],
      },
    });

    // 2. Delete menu items for test restaurants
    await prisma.menuItem.deleteMany({
      where: {
        restaurant: {
          slug: {
            in: [
              TEST_IDENTIFIERS.restASlug,
              TEST_IDENTIFIERS.restBSlug,
              TEST_IDENTIFIERS.inactiveSlug,
            ],
          },
        },
      },
    });

    // 3. Delete categories for test restaurants
    await prisma.category.deleteMany({
      where: {
        restaurant: {
          slug: {
            in: [
              TEST_IDENTIFIERS.restASlug,
              TEST_IDENTIFIERS.restBSlug,
              TEST_IDENTIFIERS.inactiveSlug,
            ],
          },
        },
      },
    });

    // 4. Delete refresh tokens for test users
    await prisma.refreshToken.deleteMany({
      where: {
        user: {
          email: { startsWith: "p3." },
        },
      },
    });

    // 5. Delete test users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p3." },
      },
    });

    // 6. Delete test restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: {
          in: [
            TEST_IDENTIFIERS.restASlug,
            TEST_IDENTIFIERS.restBSlug,
            TEST_IDENTIFIERS.inactiveSlug,
          ],
        },
      },
    });

    const remainingRestaurants = await prisma.restaurant.count({
      where: {
        slug: {
          in: [
            TEST_IDENTIFIERS.restASlug,
            TEST_IDENTIFIERS.restBSlug,
            TEST_IDENTIFIERS.inactiveSlug,
          ],
        },
      },
    });

    console.log(`✅ Phase 3 Cleanup complete. Remaining test restaurants: ${remainingRestaurants}`);
  } catch (err) {
    console.error("❌ Cleanup error:", err);
  }
}

async function runPhase3Tests() {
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
    await cleanupPhase3Data();

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          console.log(`🚀 Phase 3 Test server started at ${baseUrl}\n`);
        }
        resolve();
      });
    });

    // Seed baseline Platform Admin and Customer users
    const defaultPasswordHash = await hashPassword("StrongPassword123!");
    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.ADMIN,
        restaurantId: null,
        isActive: true,
      },
    });

    const customerUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerEmail,
        phone: TEST_IDENTIFIERS.customerPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.CUSTOMER,
        restaurantId: null,
        isActive: true,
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

    console.log("=== 1. ADMIN RESTAURANT MANAGEMENT TESTS ===");

    // Test 1.1: Customer forbidden on admin restaurant routes
    const custCreateRes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${customerToken}`,
      },
      body: JSON.stringify({
        name: "Customer Attempt",
        slug: "cust-attempt",
        phone: "+97710000000",
        email: "attempt@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel",
        latitude: 27.7,
        longitude: 85.3,
      }),
    });
    assert(custCreateRes.status === 403, "Customer creating restaurant rejected with HTTP 403");

    // Test 1.2: Admin creates Restaurant Alpha
    const createRestARes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Phase 3 Restaurant Alpha",
        slug: TEST_IDENTIFIERS.restASlug,
        phone: "+97714111111",
        email: TEST_IDENTIFIERS.restAEmail,
        district: "Kathmandu",
        addressLine: "Durbar Marg, Ward 1",
        latitude: 27.7115,
        longitude: 85.3185,
        maxDeliveryRadiusKm: 8.5,
        deliveryEnabled: true,
        deliveryCharge: 60.0,
        isActive: true,
      }),
    });
    const restAData = (await createRestARes.json()) as any;
    assert(createRestARes.status === 201, "Admin creates restaurant returns HTTP 201");
    assert(restAData.success === true, "Restaurant creation response indicates success");
    assert(restAData.data.restaurant.slug === TEST_IDENTIFIERS.restASlug, "Created restaurant slug matches");
    const restaurantAId = restAData.data.restaurant.id;

    // Test 1.3: Reject duplicate slug
    const dupSlugRes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Duplicate Slug Restaurant",
        slug: TEST_IDENTIFIERS.restASlug,
        phone: "+97714999999",
        email: "different.email@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel",
        latitude: 27.7,
        longitude: 85.3,
      }),
    });
    const dupSlugData = (await dupSlugRes.json()) as any;
    assert(dupSlugRes.status === 409, "Duplicate slug rejected with HTTP 409");
    assert(dupSlugData.error?.code === "RESTAURANT_SLUG_EXISTS", "Error code is RESTAURANT_SLUG_EXISTS");

    // Test 1.4: Reject duplicate email
    const dupEmailRes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Duplicate Email Restaurant",
        slug: "unique-slug-here",
        phone: "+97714888888",
        email: TEST_IDENTIFIERS.restAEmail,
        district: "Kathmandu",
        addressLine: "Thamel",
        latitude: 27.7,
        longitude: 85.3,
      }),
    });
    const dupEmailData = (await dupEmailRes.json()) as any;
    assert(dupEmailRes.status === 409, "Duplicate email rejected with HTTP 409");
    assert(dupEmailData.error?.code === "RESTAURANT_EMAIL_EXISTS", "Error code is RESTAURANT_EMAIL_EXISTS");

    // Test 1.5: Admin creates Restaurant Beta (Second Tenant)
    const createRestBRes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Phase 3 Restaurant Beta",
        slug: TEST_IDENTIFIERS.restBSlug,
        phone: "+97714222222",
        email: TEST_IDENTIFIERS.restBEmail,
        district: "Lalitpur",
        addressLine: "Patan, Ward 2",
        latitude: 27.671,
        longitude: 85.321,
        maxDeliveryRadiusKm: 5.0,
        deliveryEnabled: true,
        deliveryCharge: 40.0,
        isActive: true,
      }),
    });
    const restBData = (await createRestBRes.json()) as any;
    assert(createRestBRes.status === 201, "Admin creates Restaurant Beta returns HTTP 201");
    const restaurantBId = restBData.data.restaurant.id;

    // Test 1.6: Admin creates Inactive Restaurant
    const createInactiveRes = await fetch(`${baseUrl}/api/v1/admin/restaurants`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        name: "Phase 3 Inactive Restaurant",
        slug: TEST_IDENTIFIERS.inactiveSlug,
        phone: "+97714333333",
        email: TEST_IDENTIFIERS.inactiveEmail,
        district: "Bhaktapur",
        addressLine: "Suryabinayak",
        latitude: 27.67,
        longitude: 85.42,
        isActive: false,
      }),
    });
    assert(createInactiveRes.status === 201, "Admin creates inactive restaurant returns HTTP 201");

    // Test 1.7: Admin updates Restaurant Alpha
    const updateRestARes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        deliveryCharge: 75.0,
        maxDeliveryRadiusKm: 12.0,
      }),
    });
    const updateRestAData = (await updateRestARes.json()) as any;
    assert(updateRestARes.status === 200, "Admin updates restaurant returns HTTP 200");
    assert(updateRestAData.data.restaurant.deliveryCharge === 75, "Delivery charge updated correctly");
    assert(updateRestAData.data.restaurant.maxDeliveryRadiusKm === 12, "Max delivery radius updated correctly");

    // Test 1.8: Admin gets restaurant by ID
    const getRestRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const getRestData = (await getRestRes.json()) as any;
    assert(getRestRes.status === 200, "Admin gets restaurant by ID returns HTTP 200");
    assert(getRestData.data.restaurant.name === "Phase 3 Restaurant Alpha", "Restaurant name matches");

    console.log("\n=== 2. RESTAURANT STAFF PROVISIONING TESTS ===");

    // Test 2.1: Admin provisions Owner for Restaurant A
    const provOwnerRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}/staff`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: "p3.owner.a@foodbare.test",
        phone: "+9779833333331",
        role: UserRole.RESTAURANT_OWNER,
        password: "TemporaryPass123!",
        firstLoginMustChangePassword: true,
      }),
    });
    const provOwnerData = (await provOwnerRes.json()) as any;
    assert(provOwnerRes.status === 201, "Admin provisions Restaurant Owner returns HTTP 201");
    assert(provOwnerData.data.staff.role === "RESTAURANT_OWNER", "Staff role is RESTAURANT_OWNER");
    assert(provOwnerData.data.staff.restaurantId === restaurantAId, "Staff assigned to Restaurant A");
    assert(provOwnerData.data.staff.firstLoginMustChangePassword === true, "firstLoginMustChangePassword is true");

    // Test 2.2: Admin provisions Manager for Restaurant A
    const provMgrRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}/staff`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: "p3.manager.a@foodbare.test",
        phone: "+9779833333332",
        role: UserRole.RESTAURANT_MANAGER,
        password: "TemporaryPass123!",
        firstLoginMustChangePassword: true,
      }),
    });
    assert(provMgrRes.status === 201, "Admin provisions Restaurant Manager returns HTTP 201");

    // Test 2.3: Admin provisions Manager for Restaurant B (Second Tenant)
    const provMgrBRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantBId}/staff`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: "p3.manager.b@foodbare.test",
        phone: "+9779833333333",
        role: UserRole.RESTAURANT_MANAGER,
        password: "TemporaryPass123!",
        firstLoginMustChangePassword: true,
      }),
    });
    assert(provMgrBRes.status === 201, "Admin provisions Manager for Restaurant B returns HTTP 201");

    // Test 2.4: Reject invalid role in staff provisioning (e.g. CUSTOMER or ADMIN)
    const invalidRoleRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}/staff`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        email: "p3.invalid.role@foodbare.test",
        phone: "+9779833333334",
        role: UserRole.CUSTOMER,
      }),
    });
    assert(invalidRoleRes.status === 400, "Provisioning staff with CUSTOMER role rejected with HTTP 400");

    // Test 2.5: Admin lists restaurant staff
    const staffListRes = await fetch(`${baseUrl}/api/v1/admin/restaurants/${restaurantAId}/staff`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const staffListData = (await staffListRes.json()) as any;
    assert(staffListRes.status === 200, "Admin gets restaurant staff returns HTTP 200");
    assert(staffListData.data.staff.length === 2, "Restaurant A has 2 provisioned staff members");

    // Test 2.6: Staff logs in with temporary credentials
    const staffLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "p3.owner.a@foodbare.test",
        password: "TemporaryPass123!",
      }),
    });
    const staffLoginData = (await staffLoginRes.json()) as any;
    assert(staffLoginRes.status === 200, "Provisioned staff can log in with temporary password");
    assert(staffLoginData.data.user.firstLoginMustChangePassword === true, "Login user shows firstLoginMustChangePassword is true");
    const initialStaffToken = staffLoginData.data.accessToken;

    // Test 2.7: SECURITY ENFORCEMENT - Block operational endpoints when firstLoginMustChangePassword is true
    const blockedCatRes = await fetch(`${baseUrl}/api/v1/restaurant/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${initialStaffToken}`,
      },
      body: JSON.stringify({
        name: "Forbidden Category Attempt",
        displayOrder: 1,
      }),
    });
    const blockedCatData = (await blockedCatRes.json()) as any;
    assert(blockedCatRes.status === 403, "Staff with temporary password blocked from creating category with HTTP 403");
    assert(blockedCatData.error?.code === "PASSWORD_CHANGE_REQUIRED", "Error code is PASSWORD_CHANGE_REQUIRED");

    // Test 2.8: SECURITY ENFORCEMENT - Block menu-items reading before password change
    const blockedMenuRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items`, {
      headers: { Authorization: `Bearer ${initialStaffToken}` },
    });
    const blockedMenuData = (await blockedMenuRes.json()) as any;
    assert(blockedMenuRes.status === 403, "Staff with temporary password blocked from reading menu items with HTTP 403");
    assert(blockedMenuData.error?.code === "PASSWORD_CHANGE_REQUIRED", "Error code is PASSWORD_CHANGE_REQUIRED");

    // Test 2.9: PERMITTED WORKFLOW - Staff CAN access /api/v1/auth/me before password change
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${initialStaffToken}` },
    });
    const meData = (await meRes.json()) as any;
    assert(meRes.status === 200, "Staff can access /me before password change returns HTTP 200");
    assert(meData.data.user.firstLoginMustChangePassword === true, "User in /me confirms firstLoginMustChangePassword is true");

    // Test 2.10: PERMITTED WORKFLOW - Staff changes temporary password to permanent password
    const changePassRes = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${initialStaffToken}`,
      },
      body: JSON.stringify({
        currentPassword: "TemporaryPass123!",
        newPassword: "PermanentStrongPass123!",
      }),
    });
    const changePassData = (await changePassRes.json()) as any;
    assert(changePassRes.status === 200, "Staff password change returns HTTP 200");
    assert(changePassData.data.user.firstLoginMustChangePassword === false, "firstLoginMustChangePassword is now false");
    const ownerAToken = changePassData.data.accessToken;

    // Test 2.11: POST-RESET INVALIDATION - Old temporary access token is rejected due to tokenVersion increment
    const staleTokenRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${initialStaffToken}` },
    });
    const staleTokenData = (await staleTokenRes.json()) as any;
    assert(staleTokenRes.status === 401, "Old access token after password change rejected with HTTP 401");
    assert(staleTokenData.error?.code === "SESSION_REVOKED", "Old access token rejected with SESSION_REVOKED");

    // Login for Manager B to obtain their active JWT token and change temporary password
    const mgrBLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "p3.manager.b@foodbare.test",
        password: "TemporaryPass123!",
      }),
    });
    const mgrBLoginData = (await mgrBLoginRes.json()) as any;
    assert(mgrBLoginRes.status === 200, "Manager B login with temporary password succeeds");
    const initialManagerBToken = mgrBLoginData.data.accessToken;

    // Manager B changes password
    const mgrBChangePassRes = await fetch(`${baseUrl}/api/v1/auth/change-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${initialManagerBToken}`,
      },
      body: JSON.stringify({
        currentPassword: "TemporaryPass123!",
        newPassword: "PermanentManagerPass123!",
      }),
    });
    const mgrBChangePassData = (await mgrBChangePassRes.json()) as any;
    assert(mgrBChangePassRes.status === 200, "Manager B password change succeeds");
    const managerBToken = mgrBChangePassData.data.accessToken;

    console.log("\n=== 3. CATEGORY MANAGEMENT & MULTI-TENANT ISOLATION TESTS ===");

    // Test 3.1: Owner of Restaurant A creates Category in Restaurant A
    const createCatARes = await fetch(`${baseUrl}/api/v1/restaurant/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({
        name: "Momo & Dumplings",
        displayOrder: 1,
        isActive: true,
      }),
    });
    const catAData = (await createCatARes.json()) as any;
    assert(createCatARes.status === 201, "Restaurant staff creates category returns HTTP 201");
    assert(catAData.data.category.restaurantId === restaurantAId, "Category tied to staff restaurant tenant");
    const categoryAId = catAData.data.category.id;

    // Test 3.2: Create Second Category for Restaurant A (for deletion test)
    const createCatA2Res = await fetch(`${baseUrl}/api/v1/restaurant/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({
        name: "Empty Category",
        displayOrder: 99,
        isActive: true,
      }),
    });
    const catA2Data = (await createCatA2Res.json()) as any;
    const categoryA2Id = catA2Data.data.category.id;

    // Test 3.3: Manager of Restaurant B creates Category in Restaurant B
    const createCatBRes = await fetch(`${baseUrl}/api/v1/restaurant/categories`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${managerBToken}`,
      },
      body: JSON.stringify({
        name: "Woodfired Pizzas",
        displayOrder: 1,
        isActive: true,
      }),
    });
    const catBData = (await createCatBRes.json()) as any;
    assert(createCatBRes.status === 201, "Restaurant B staff creates category returns HTTP 201");
    assert(catBData.data.category.restaurantId === restaurantBId, "Category tied to Restaurant B");
    const categoryBId = catBData.data.category.id;

    // Test 3.4: Restaurant A staff reads their own categories
    const getCatARes = await fetch(`${baseUrl}/api/v1/restaurant/categories`, {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    const getCatAData = (await getCatARes.json()) as any;
    assert(getCatARes.status === 200, "Get restaurant categories returns HTTP 200");
    const catIdsA = getCatAData.data.categories.map((c: any) => c.id);
    assert(catIdsA.includes(categoryAId), "Categories include Restaurant A's category");
    assert(!catIdsA.includes(categoryBId), "Categories strictly EXCLUDE Restaurant B's category (Tenant Isolation)");

    // Test 3.5: CROSS-TENANT ATTACK: Restaurant A staff attempts to modify Restaurant B's category
    const crossCatUpdateRes = await fetch(`${baseUrl}/api/v1/restaurant/categories/${categoryBId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({ name: "Hacked Category Name" }),
    });
    assert(crossCatUpdateRes.status === 404, "Cross-tenant category update rejected with HTTP 404");

    // Test 3.6: CROSS-TENANT ATTACK: Restaurant A staff attempts to delete Restaurant B's category
    const crossCatDelRes = await fetch(`${baseUrl}/api/v1/restaurant/categories/${categoryBId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert(crossCatDelRes.status === 404, "Cross-tenant category delete rejected with HTTP 404");

    // Test 3.7: Delete empty category in own restaurant
    const delEmptyCatRes = await fetch(`${baseUrl}/api/v1/restaurant/categories/${categoryA2Id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert(delEmptyCatRes.status === 200, "Delete empty category returns HTTP 200");

    console.log("\n=== 4. MENU ITEM MANAGEMENT & MULTI-TENANT ISOLATION TESTS ===");

    // Test 4.1: Owner of Restaurant A creates Menu Item in Restaurant A
    const createItemARes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({
        categoryId: categoryAId,
        name: "Steamed Buff Momo",
        description: "Juicy water buffalo dumplings served with fiery tomato-sesame chutney",
        price: 180.0,
        isAvailable: true,
      }),
    });
    const itemAData = (await createItemARes.json()) as any;
    assert(createItemARes.status === 201, "Create menu item returns HTTP 201");
    assert(itemAData.data.menuItem.restaurantId === restaurantAId, "Menu item belongs to Restaurant A");
    assert(itemAData.data.menuItem.price === 180, "Menu item price is correctly formatted");
    const itemAId = itemAData.data.menuItem.id;

    // Test 4.2: Owner creates second item in Restaurant A (for deletion test)
    const createItemA2Res = await fetch(`${baseUrl}/api/v1/restaurant/menu-items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({
        categoryId: categoryAId,
        name: "Temporary Item",
        price: 50.0,
      }),
    });
    const itemA2Data = (await createItemA2Res.json()) as any;
    const itemA2Id = itemA2Data.data.menuItem.id;

    // Test 4.3: CROSS-TENANT CATEGORY LINKING ATTACK:
    // Restaurant A staff tries to create a menu item pointing to Restaurant B's category
    const crossLinkCatRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({
        categoryId: categoryBId, // Belongs to Restaurant B!
        name: "Malicious Cross-Tenant Item",
        price: 200.0,
      }),
    });
    assert(crossLinkCatRes.status === 400, "Cross-tenant category linking rejected with HTTP 400");

    // Test 4.4: Restaurant B staff creates menu item in Restaurant B
    const createItemBRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${managerBToken}`,
      },
      body: JSON.stringify({
        categoryId: categoryBId,
        name: "Margherita Pizza",
        price: 450.0,
        isAvailable: true,
      }),
    });
    const itemBData = (await createItemBRes.json()) as any;
    assert(createItemBRes.status === 201, "Restaurant B staff creates menu item returns HTTP 201");
    const itemBId = itemBData.data.menuItem.id;

    // Test 4.5: CROSS-TENANT ITEM READ: Restaurant A staff queries item from Restaurant B
    const crossReadItemRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items/${itemBId}`, {
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert(crossReadItemRes.status === 404, "Cross-tenant menu item read rejected with HTTP 404");

    // Test 4.6: CROSS-TENANT ITEM UPDATE: Restaurant A staff attempts to update Restaurant B's item
    const crossUpdateItemRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items/${itemBId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerAToken}`,
      },
      body: JSON.stringify({ price: 10.0 }),
    });
    assert(crossUpdateItemRes.status === 404, "Cross-tenant menu item update rejected with HTTP 404");

    // Test 4.7: CROSS-TENANT ITEM DELETE: Restaurant A staff attempts to delete Restaurant B's item
    const crossDeleteItemRes = await fetch(`${baseUrl}/api/v1/restaurant/menu-items/${itemBId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert(crossDeleteItemRes.status === 404, "Cross-tenant menu item delete rejected with HTTP 404");

    // Test 4.8: Prevent category deletion when it contains menu items (Foreign Key / Integrity)
    const delCatWithItemsRes = await fetch(`${baseUrl}/api/v1/restaurant/categories/${categoryAId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    const delCatWithItemsData = (await delCatWithItemsRes.json()) as any;
    assert(delCatWithItemsRes.status === 409, "Deleting category with active menu items rejected with HTTP 409");
    assert(delCatWithItemsData.error?.code === "CATEGORY_NOT_EMPTY", "Returns CATEGORY_NOT_EMPTY code");

    // Test 4.9: Delete unlinked menu item
    const delItemA2Res = await fetch(`${baseUrl}/api/v1/restaurant/menu-items/${itemA2Id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${ownerAToken}` },
    });
    assert(delItemA2Res.status === 200, "Delete unlinked menu item returns HTTP 200");

    console.log("\n=== 5. PUBLIC DISCOVERY & CATALOG FILTERING TESTS ===");

    // Test 5.1: Public discovery lists active restaurants only
    const pubRestRes = await fetch(`${baseUrl}/api/v1/restaurants`);
    const pubRestData = (await pubRestRes.json()) as any;
    assert(pubRestRes.status === 200, "Public restaurants discovery returns HTTP 200");
    const pubSlugs = pubRestData.data.restaurants.map((r: any) => r.slug);
    assert(pubSlugs.includes(TEST_IDENTIFIERS.restASlug), "Active Restaurant Alpha is included in public catalog");
    assert(pubSlugs.includes(TEST_IDENTIFIERS.restBSlug), "Active Restaurant Beta is included in public catalog");
    assert(!pubSlugs.includes(TEST_IDENTIFIERS.inactiveSlug), "Inactive restaurant is strictly excluded from public catalog");

    // Test 5.2: Public query by slug for active restaurant -> 200 OK
    const pubSlugRes = await fetch(`${baseUrl}/api/v1/restaurants/${TEST_IDENTIFIERS.restASlug}`);
    assert(pubSlugRes.status === 200, "Public restaurant lookup by slug returns HTTP 200");

    // Test 5.3: Public query by slug for inactive restaurant -> 404 Not Found
    const pubInactiveRes = await fetch(`${baseUrl}/api/v1/restaurants/${TEST_IDENTIFIERS.inactiveSlug}`);
    assert(pubInactiveRes.status === 404, "Public lookup of inactive restaurant rejected with HTTP 404");

    // Test 5.4: Public categories for restaurant -> active categories only
    const pubCatRes = await fetch(`${baseUrl}/api/v1/restaurants/${TEST_IDENTIFIERS.restASlug}/categories`);
    const pubCatData = (await pubCatRes.json()) as any;
    assert(pubCatRes.status === 200, "Public categories returns HTTP 200");
    assert(pubCatData.data.categories.length >= 1, "Public categories list active categories");

    // Test 5.5: Public menu items -> available items in active categories only
    // Create an unavailable item in Restaurant A
    await prisma.menuItem.create({
      data: {
        restaurantId: restaurantAId,
        categoryId: categoryAId,
        name: "Sold Out Special",
        price: 300.0,
        isAvailable: false, // Inactive / Sold Out
      },
    });

    const pubMenuRes = await fetch(`${baseUrl}/api/v1/restaurants/${TEST_IDENTIFIERS.restASlug}/menu-items`);
    const pubMenuData = (await pubMenuRes.json()) as any;
    assert(pubMenuRes.status === 200, "Public menu items lookup returns HTTP 200");
    const itemNames = pubMenuData.data.menuItems.map((m: any) => m.name);
    assert(itemNames.includes("Steamed Buff Momo"), "Available item is included in public menu");
    assert(!itemNames.includes("Sold Out Special"), "Unavailable item is strictly excluded from public menu");

    console.log("\n=== 6. AUDIT LOGGING VERIFICATION TESTS ===");

    // Verify Audit Logs exist for administrative actions
    const auditRestCreated = await prisma.auditLog.findFirst({
      where: {
        action: "RESTAURANT_CREATED",
        entityId: restaurantAId,
      },
    });
    assert(!!auditRestCreated, "AuditLog recorded for RESTAURANT_CREATED");

    const auditStaffProv = await prisma.auditLog.findFirst({
      where: {
        action: "STAFF_PROVISIONED",
      },
    });
    assert(!!auditStaffProv, "AuditLog recorded for STAFF_PROVISIONED");
    const staffProvValues = JSON.stringify(auditStaffProv?.newValues || {});
    assert(!staffProvValues.includes("TemporaryPass123!"), "AuditLog STAFF_PROVISIONED does not contain raw password");
    assert(!staffProvValues.includes("passwordHash"), "AuditLog STAFF_PROVISIONED does not contain passwordHash");

    const auditPassChanged = await prisma.auditLog.findFirst({
      where: {
        action: "PASSWORD_CHANGED",
      },
    });
    assert(!!auditPassChanged, "AuditLog recorded for PASSWORD_CHANGED");

    const auditCatCreated = await prisma.auditLog.findFirst({
      where: {
        action: "CATEGORY_CREATED",
        entityId: categoryAId,
      },
    });
    assert(!!auditCatCreated, "AuditLog recorded for CATEGORY_CREATED");

    const auditItemCreated = await prisma.auditLog.findFirst({
      where: {
        action: "MENU_ITEM_CREATED",
        entityId: itemAId,
      },
    });
    assert(!!auditItemCreated, "AuditLog recorded for MENU_ITEM_CREATED");

  } finally {
    await cleanupPhase3Data();
    if (server) {
      server.close();
    }
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`PHASE 3 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runPhase3Tests().catch((err) => {
  console.error("Phase 3 Test execution failed:", err);
  process.exit(1);
});

