import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { adminRestaurantService } from "../src/modules/restaurant/admin.restaurant.service.js";
import { authService } from "../src/modules/auth/auth.service.js";

let passed = 0;
let failed = 0;

function assert(condition: boolean, message: string): void {
  if (condition) {
    passed++;
    console.log(`  ✅ [PASS] ${message}`);
  } else {
    failed++;
    console.error(`  ❌ [FAIL] ${message}`);
    throw new Error(`Assertion failed: ${message}`);
  }
}

async function verifyOwnerProvisioningOnCreate(): Promise<void> {
  console.log("\n==================================================================");
  console.log("  VERIFY RESTAURANT CREATION WITH OWNER ACCOUNT PROVISIONING      ");
  console.log("==================================================================\n");

  let createdRestoId: string | null = null;
  let createdOwnerId: string | null = null;
  const testEmail = `owner.test.${Date.now()}@nepalkitchen.com`;
  const testPhone = `+97798${Math.floor(10000000 + Math.random() * 90000000).toString().slice(0, 8)}`;
  const testPassword = "OwnerSecret@2026!";

  try {
    // 1. Create Restaurant with Owner Password
    console.log("--- 1. Create Restaurant with Owner Password Payload ---");
    const createdResto = await adminRestaurantService.createRestaurant({
      name: "Nepal Heritage Kitchen",
      slug: `nepal-heritage-${Date.now()}`,
      phone: testPhone,
      email: testEmail,
      password: testPassword,
      district: "Kathmandu",
      addressLine: "Thamel Marg, Ward 26",
      latitude: 27.715,
      longitude: 85.312,
      maxDeliveryRadiusKm: 8,
      deliveryCharge: 60,
    });

    createdRestoId = createdResto.id;
    assert(Boolean(createdResto.id), "Restaurant created successfully");
    assert(createdResto.email === testEmail, "Restaurant email matches input");

    // 2. Verify RESTAURANT_OWNER user account exists in DB
    console.log("\n--- 2. Database User Account Verification ---");
    const ownerUser = await prisma.user.findUnique({
      where: { email: testEmail },
    });

    assert(Boolean(ownerUser), "RESTAURANT_OWNER user account was automatically created");
    createdOwnerId = ownerUser!.id;
    assert(ownerUser!.role === UserRole.RESTAURANT_OWNER, "User role is strictly RESTAURANT_OWNER");
    assert(ownerUser!.restaurantId === createdResto.id, "User restaurantId is linked to newly created restaurant");
    assert(ownerUser!.isActive === true, "Owner account is active by default");
    assert(ownerUser!.phone === testPhone, "Owner account phone matches restaurant phone");

    // 3. Authenticate as the Restaurant Owner
    console.log("\n--- 3. Restaurant Owner Authentication Flow ---");
    // 3a: Incorrect password rejection
    try {
      await authService.login({
        identifier: testEmail,
        password: "WrongPassword999!",
      });
      assert(false, "Login with wrong password must throw");
    } catch (err: any) {
      assert(err.code === "INVALID_CREDENTIALS", "Wrong password correctly rejected with INVALID_CREDENTIALS");
    }

    // 3b: Login using Owner Email
    const loginEmailResult = await authService.login({
      identifier: testEmail,
      password: testPassword,
    });

    assert(Boolean(loginEmailResult.accessToken), "Login with owner email issued valid access token");
    assert(loginEmailResult.user.role === "RESTAURANT_OWNER", "Logged-in user role is RESTAURANT_OWNER");
    assert(loginEmailResult.user.restaurantId === createdResto.id, "Logged-in user restaurantId matches created restaurant");

    // 3c: Login using Owner Phone
    const loginPhoneResult = await authService.login({
      identifier: testPhone,
      password: testPassword,
    });

    assert(Boolean(loginPhoneResult.accessToken), "Login with owner phone issued valid access token");
    assert(loginPhoneResult.user.email === testEmail, "Logged-in user email matches owner email");

    // 4. Duplicate Owner Email Rejection
    console.log("\n--- 4. Duplicate Email / Phone Protection ---");
    try {
      await adminRestaurantService.createRestaurant({
        name: "Conflicting Kitchen",
        slug: `conflicting-${Date.now()}`,
        phone: "+9779811223344",
        email: testEmail, // same email
        password: "SomePassword123!",
        district: "Lalitpur",
        addressLine: "Patan",
        latitude: 27.67,
        longitude: 85.32,
        maxDeliveryRadiusKm: 5,
      });
      assert(false, "Duplicate email restaurant creation must fail");
    } catch (err: any) {
      assert(err.statusCode === 409 || err.code === "CONFLICT", "Rejected duplicate restaurant email with 409 Conflict");
    }

  } finally {
    // 5. Cleanup
    console.log("\n--- 5. Cleanup Test Records ---");
    if (createdOwnerId) {
      await prisma.user.delete({ where: { id: createdOwnerId } }).catch(() => {});
      console.log(`  🧹 Cleaned up test owner user ${createdOwnerId}`);
    }
    if (createdRestoId) {
      await prisma.restaurant.delete({ where: { id: createdRestoId } }).catch(() => {});
      console.log(`  🧹 Cleaned up test restaurant ${createdRestoId}`);
    }
    await disconnectDatabase();
  }

  console.log("\n==================================================================");
  console.log(`  TOTAL: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log("==================================================================\n");

  if (failed > 0) {
    throw new Error(`Verification failed with ${failed} failure(s).`);
  }
}

verifyOwnerProvisioningOnCreate().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});

