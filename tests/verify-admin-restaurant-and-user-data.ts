import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { createRestaurantSchema } from "../src/modules/restaurant/restaurant.validation.js";
import { adminRestaurantService } from "../src/modules/restaurant/admin.restaurant.service.js";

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

export async function runVerification(): Promise<void> {
  console.log("\n==================================================================");
  console.log("  FOODBARI RESTAURANT CREATION & REAL DATA VERIFICATION SUITE    ");
  console.log("==================================================================\n");

  let createdRestaurantId: string | null = null;
  let autoSlugRestaurantId: string | null = null;

  try {
    // ---------------------------------------------------------
    // 1. Prisma User Model Contract & DB Cleanliness Verification
    // ---------------------------------------------------------
    console.log("--- 1. User Model Schema & Data Cleanliness ---");
    const adminUser = await prisma.user.findUnique({
      where: { email: "admin@foodbari.com" },
    });

    assert(Boolean(adminUser), "Super Admin exists in database");
    assert(adminUser?.role === UserRole.ADMIN, "Super Admin role is strictly ADMIN");

    // Check user fields: ensure no fabricated avatar / dob / gender fields in DB
    const userKeys = Object.keys(adminUser || {});
    assert(!userKeys.includes("avatar"), "User schema strictly has no 'avatar' column");
    assert(!userKeys.includes("dob"), "User schema strictly has no 'dob' column");
    assert(!userKeys.includes("gender"), "User schema strictly has no 'gender' column");

    // Verify existing customer user
    const customer = await prisma.user.findFirst({
      where: { role: UserRole.CUSTOMER },
    });
    if (customer) {
      console.log(`  ℹ️ Found existing registered customer: ${customer.email} (${customer.phone})`);
      assert(customer.role === UserRole.CUSTOMER, "Customer has CUSTOMER role");
      assert(customer.restaurantId === null, "Customer has null restaurantId");
    }

    // ---------------------------------------------------------
    // 2. Restaurant Creation Schema Validation
    // ---------------------------------------------------------
    console.log("\n--- 2. Restaurant Creation Schema Validation ---");

    // Case 2a: Missing required field (name)
    const missingNameResult = createRestaurantSchema.safeParse({
      phone: "+977 9801234567",
      email: "test@kitchen.com",
      district: "Kathmandu",
      addressLine: "Thamel Marg, Kathmandu",
      latitude: 27.7172,
      longitude: 85.3240,
      maxDeliveryRadiusKm: 5,
    });
    assert(!missingNameResult.success, "Fails validation when required 'name' is missing");

    // Case 2b: Missing slug is now allowed (auto-slugified by service)
    const missingSlugResult = createRestaurantSchema.safeParse({
      name: "Kathmandu Momo House",
      phone: "+977 9801234567",
      email: "momo@kathmandu.com",
      district: "Kathmandu",
      addressLine: "Thamel Marg, Kathmandu",
      latitude: 27.7172,
      longitude: 85.3240,
      maxDeliveryRadiusKm: 5,
      deliveryCharge: 60,
    });
    assert(missingSlugResult.success, "Schema permits missing slug (optional for auto-generation)");

    // Case 2c: Provided slug passes schema validation
    const validSlugResult = createRestaurantSchema.safeParse({
      name: "Kathmandu Momo House",
      slug: "kathmandu-momo-house",
      phone: "+977 9801234567",
      email: "momo@kathmandu.com",
      district: "Kathmandu",
      addressLine: "Thamel Marg, Kathmandu",
      latitude: 27.7172,
      longitude: 85.3240,
      maxDeliveryRadiusKm: 5,
      deliveryCharge: 50,
    });
    assert(validSlugResult.success, "Schema accepts valid explicit slug and deliveryCharge");

    // Case 2d: Invalid slug format rejected
    const invalidSlugResult = createRestaurantSchema.safeParse({
      name: "Kathmandu Momo House",
      slug: "Kathmandu Momo House!!!",
      phone: "+977 9801234567",
      email: "momo@kathmandu.com",
      district: "Kathmandu",
      addressLine: "Thamel Marg, Kathmandu",
      latitude: 27.7172,
      longitude: 85.3240,
      maxDeliveryRadiusKm: 5,
    });
    assert(!invalidSlugResult.success, "Schema rejects non-kebab-case slug with uppercase and special chars");

    // ---------------------------------------------------------
    // 3. Admin Restaurant Service: Explicit Slug Creation
    // ---------------------------------------------------------
    console.log("\n--- 3. Admin Restaurant Service: Explicit Slug Creation ---");
    const testSlug = `test-verif-kitchen-${Date.now()}`;
    const createdWithExplicitSlug = await adminRestaurantService.createRestaurant({
      name: "Verification Test Kitchen",
      slug: testSlug,
      phone: "+977 9811223344",
      email: `verif-${Date.now()}@testkitchen.com`,
      district: "Kathmandu",
      addressLine: "Durbar Marg, Kathmandu",
      latitude: 27.7100,
      longitude: 85.3200,
      maxDeliveryRadiusKm: 6.5,
      deliveryCharge: 75,
    });

    createdRestaurantId = createdWithExplicitSlug.id;
    assert(Boolean(createdWithExplicitSlug.id), "Restaurant created successfully with explicit slug");
    assert(createdWithExplicitSlug.slug === testSlug, `Persisted slug matches explicit slug: ${createdWithExplicitSlug.slug}`);
    assert(createdWithExplicitSlug.deliveryCharge === 75, "Persisted deliveryCharge matches input (75)");
    assert(createdWithExplicitSlug.isActive === true, "New restaurant is active by default");
    assert(createdWithExplicitSlug.latitude === 27.71, "Latitude persisted correctly");
    assert(createdWithExplicitSlug.longitude === 85.32, "Longitude persisted correctly");

    // Duplicate slug check: Attempting to create duplicate slug must fail with 409
    try {
      await adminRestaurantService.createRestaurant({
        name: "Verification Duplicate Kitchen",
        slug: testSlug,
        phone: "+977 9899887766",
        email: `dup-${Date.now()}@testkitchen.com`,
        district: "Lalitpur",
        addressLine: "Patan Dhoka, Lalitpur",
        latitude: 27.6700,
        longitude: 85.3200,
        maxDeliveryRadiusKm: 5,
      });
      assert(false, "Duplicate slug creation should throw 409 Conflict");
    } catch (err: any) {
      assert(err.statusCode === 409 || err.code === "CONFLICT", `Duplicate slug throws Conflict (code: ${err.code || err.statusCode})`);
    }

    // ---------------------------------------------------------
    // 4. Admin Restaurant Service: Auto-Slugify Creation
    // ---------------------------------------------------------
    console.log("\n--- 4. Admin Restaurant Service: Auto-Slugify Creation ---");
    const uniqueSuffix = Date.now().toString().slice(-4);
    const autoSlugName = `Patan Newari Khaja Ghar ${uniqueSuffix}`;
    const createdWithAutoSlug = await adminRestaurantService.createRestaurant({
      name: autoSlugName,
      phone: "+977 9822334455",
      email: `autoslug-${Date.now()}@patan.com`,
      district: "Lalitpur",
      addressLine: "Mangal Bazaar, Patan",
      latitude: 27.6744,
      longitude: 85.3253,
      maxDeliveryRadiusKm: 4.0,
      deliveryCharge: 50,
    });

    autoSlugRestaurantId = createdWithAutoSlug.id;
    assert(Boolean(createdWithAutoSlug.id), "Restaurant created successfully without explicit slug");
    assert(createdWithAutoSlug.slug.startsWith("patan-newari-khaja-ghar"), `Slug was auto-generated correctly: ${createdWithAutoSlug.slug}`);
    assert(createdWithAutoSlug.deliveryCharge === 50, "Delivery charge persisted correctly");

  } finally {
    // ---------------------------------------------------------
    // 5. Cleanup Test Artifacts from Database
    // ---------------------------------------------------------
    console.log("\n--- 5. Cleanup Test Records ---");
    if (createdRestaurantId) {
      await prisma.restaurant.delete({ where: { id: createdRestaurantId } }).catch(() => {});
      console.log(`  🧹 Cleaned up test restaurant ${createdRestaurantId}`);
    }
    if (autoSlugRestaurantId) {
      await prisma.restaurant.delete({ where: { id: autoSlugRestaurantId } }).catch(() => {});
      console.log(`  🧹 Cleaned up auto-slug test restaurant ${autoSlugRestaurantId}`);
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

runVerification().catch((err) => {
  console.error("Test execution aborted:", err);
  process.exit(1);
});

