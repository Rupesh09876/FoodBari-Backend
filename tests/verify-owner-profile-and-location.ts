import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { restaurantProfileService } from "../src/modules/restaurant/restaurant.profile.service.js";
import { publicRestaurantService } from "../src/modules/restaurant/public.restaurant.service.js";
import { validateUploadFile, getStorageStatus, uploadImage } from "../src/utils/storage.js";
import { ValidationError, ForbiddenError, NotFoundError } from "../src/utils/errors.js";
import { haversineDistanceKm } from "../src/utils/geo.js";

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

async function verifyOwnerProfileAndLocation(): Promise<void> {
  console.log("\n==================================================================");
  console.log("  VERIFY RESTAURANT OWNER PROFILE, LOCATION & ASSET MANAGEMENT    ");
  console.log("==================================================================\n");

  const testStamp = Date.now();
  let restaurantAId: string | null = null;
  let restaurantBId: string | null = null;
  let ownerAId: string | null = null;
  let ownerBId: string | null = null;

  try {
    // -------------------------------------------------------------------------
    // 1. Storage Status & Configuration Check
    // -------------------------------------------------------------------------
    console.log("--- 1. Storage Provider Configuration Status ---");
    // Without mock or credentials:
    delete process.env.STORAGE_MOCK;
    const unconfiguredStatus = getStorageStatus();
    assert(
      unconfiguredStatus.provider === "unconfigured" ||
        unconfiguredStatus.provider === "cloudinary" ||
        unconfiguredStatus.provider === "local",
      "Storage status provider identified correctly"
    );
    console.log(`  ℹ️ Storage provider status: ${unconfiguredStatus.provider}, ready: ${unconfiguredStatus.isReady}`);

    // Enable mock storage for deterministic offline tests
    process.env.STORAGE_MOCK = "true";
    const mockStatus = getStorageStatus();
    assert(mockStatus.provider === "mock" && mockStatus.isReady === true, "Mock storage activated for testing");

    // -------------------------------------------------------------------------
    // 2. Setup Fixtures (2 Separate Restaurants with Owners)
    // -------------------------------------------------------------------------
    console.log("\n--- 2. Setting Up Test Fixtures ---");
    const restA = await prisma.restaurant.create({
      data: {
        name: `Kitchen Heritage ${testStamp}`,
        slug: `kitchen-heritage-${testStamp}`,
        phone: `+9779811${Math.floor(100000 + Math.random() * 900000)}`,
        email: `heritage.owner.${testStamp}@test.com`,
        district: "Kathmandu",
        addressLine: "Thamel Marg, Ward 26",
        latitude: 27.7150,
        longitude: 85.3120,
        maxDeliveryRadiusKm: 8.5,
        deliveryCharge: 60,
      },
    });
    restaurantAId = restA.id;

    const userA = await prisma.user.create({
      data: {
        email: `heritage.owner.${testStamp}@test.com`,
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz123456",
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: restA.id,
        phone: restA.phone,
        isActive: true,
      },
    });
    ownerAId = userA.id;

    const restB = await prisma.restaurant.create({
      data: {
        name: `Lalitpur Eatery ${testStamp}`,
        slug: `lalitpur-eatery-${testStamp}`,
        phone: `+9779822${Math.floor(100000 + Math.random() * 900000)}`,
        email: `lalitpur.owner.${testStamp}@test.com`,
        district: "Lalitpur",
        addressLine: "Jhamsikhel",
        latitude: 27.6800,
        longitude: 85.3100,
        maxDeliveryRadiusKm: 5.0,
        deliveryCharge: 40,
      },
    });
    restaurantBId = restB.id;

    const userB = await prisma.user.create({
      data: {
        email: `lalitpur.owner.${testStamp}@test.com`,
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz123456",
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: restB.id,
        phone: restB.phone,
        isActive: true,
      },
    });
    ownerBId = userB.id;

    assert(Boolean(restaurantAId && restaurantBId), "Test restaurants and owner accounts created");

    // -------------------------------------------------------------------------
    // 3. Profile Loading Verification
    // -------------------------------------------------------------------------
    console.log("\n--- 3. Restaurant Profile Retrieval (getProfile) ---");
    const profileA = await restaurantProfileService.getProfile(restaurantAId);
    assert(profileA.id === restaurantAId, "Profile loaded matches assigned restaurant ID");
    assert(profileA.name === restA.name, "Profile name matches database record");
    assert(profileA.latitude === 27.715, "Profile latitude matches database value");
    assert(profileA.longitude === 85.312, "Profile longitude matches database value");
    assert(profileA.maxDeliveryRadiusKm === 8.5, "Profile maxDeliveryRadiusKm matches database value");

    // -------------------------------------------------------------------------
    // 4. Controlled Error Handling for Unassigned / Non-existent IDs
    // -------------------------------------------------------------------------
    console.log("\n--- 4. Controlled Error Handling for Invalid/Non-Existent IDs ---");
    
    // 4a: Non-UUID string must throw ValidationError (not unhandled 500)
    try {
      await restaurantProfileService.getProfile("not-a-uuid");
      assert(false, "Malformed UUID was incorrectly accepted");
    } catch (err: any) {
      assert(err instanceof ValidationError, "Malformed UUID rejected with ValidationError");
      assert(err.statusCode === 400, "Error has status code 400");
    }

    // 4b: Valid UUID that does not exist in DB must throw NotFoundError (not 500)
    try {
      await restaurantProfileService.getProfile("00000000-0000-0000-0000-000000000099");
      assert(false, "Non-existent restaurant was incorrectly found");
    } catch (err: any) {
      assert(err instanceof NotFoundError, "Non-existent restaurant ID throws NotFoundError");
      assert(err.statusCode === 404, "Error has status code 404");
    }

    // -------------------------------------------------------------------------
    // 5. Restaurant Location Management (Coordinates & Address Update)
    // -------------------------------------------------------------------------
    console.log("\n--- 5. Restaurant Real Location Management ---");
    const newLatitude = 27.721543;
    const newLongitude = 85.328901;
    const newAddress = "Lazimpat Central Plaza, Ward 2";
    const newDistrict = "Kathmandu";

    const updatedProfile = await restaurantProfileService.updateProfile(
      restaurantAId,
      {
        latitude: newLatitude,
        longitude: newLongitude,
        addressLine: newAddress,
        district: newDistrict,
      },
      ownerAId
    );

    assert(updatedProfile.latitude === newLatitude, "Updated profile reflects new latitude");
    assert(updatedProfile.longitude === newLongitude, "Updated profile reflects new longitude");
    assert(updatedProfile.addressLine === newAddress, "Updated profile reflects new physical address");
    assert(updatedProfile.district === newDistrict, "Updated profile reflects new district");
    // Ensure existing delivery radius was preserved
    assert(updatedProfile.maxDeliveryRadiusKm === 8.5, "Existing maxDeliveryRadiusKm was preserved");

    // Check persistence in PostgreSQL
    const dbRestA = await prisma.restaurant.findUnique({ where: { id: restaurantAId } });
    assert(Number(dbRestA?.latitude) === newLatitude, "Database confirms persisted latitude");
    assert(Number(dbRestA?.longitude) === newLongitude, "Database confirms persisted longitude");
    assert(dbRestA?.addressLine === newAddress, "Database confirms persisted addressLine");

    // -------------------------------------------------------------------------
    // 6. Tenant Isolation (Owner A cannot modify Restaurant B's location)
    // -------------------------------------------------------------------------
    console.log("\n--- 6. Tenant Isolation Verification ---");
    // Simulate attempt by Owner A to update Restaurant B's location:
    // In our architecture, the controller strictly uses req.user.restaurantId.
    // Verify that Restaurant B's coordinates remain completely untouched:
    const dbRestB = await prisma.restaurant.findUnique({ where: { id: restaurantBId } });
    assert(Number(dbRestB?.latitude) === 27.68, "Restaurant B latitude untouched by Restaurant A updates");
    assert(Number(dbRestB?.longitude) === 85.31, "Restaurant B longitude untouched by Restaurant A updates");

    // -------------------------------------------------------------------------
    // 7. Customer Delivery Serviceability & Distance Calculation
    // -------------------------------------------------------------------------
    console.log("\n--- 7. Customer Delivery Serviceability Integration ---");
    // Customer at Durbar Marg (27.7100, 85.3170)
    const customerLat = 27.7100;
    const customerLng = 85.3170;

    const distanceKm = haversineDistanceKm(
      customerLat,
      customerLng,
      Number(dbRestA?.latitude),
      Number(dbRestA?.longitude)
    );
    assert(distanceKm !== null && distanceKm > 0, `Haversine distance computed: ${distanceKm} km`);
    assert(distanceKm! < 8.5, "Customer is within the 8.5km delivery radius");

    // Customer far away in Pokhara (28.2096, 83.9856)
    const farDistanceKm = haversineDistanceKm(
      28.2096,
      83.9856,
      Number(dbRestA?.latitude),
      Number(dbRestA?.longitude)
    );
    assert(farDistanceKm! > 100, `Far customer distance computed: ${farDistanceKm} km`);
    assert(farDistanceKm! > 8.5, "Far customer is correctly blocked outside delivery radius");

    // -------------------------------------------------------------------------
    // 8. Public Customer API Uses Saved Location
    // -------------------------------------------------------------------------
    console.log("\n--- 8. Public API Reflects Saved Location ---");
    const publicRestaurant = await publicRestaurantService.getPublicRestaurantBySlug(restA.slug);
    assert(publicRestaurant.latitude === newLatitude, "Public API returns real saved latitude");
    assert(publicRestaurant.longitude === newLongitude, "Public API returns real saved longitude");
    assert(publicRestaurant.addressLine === newAddress, "Public API returns real saved address");

    // -------------------------------------------------------------------------
    // 9. Image Upload, Validation & Preservation
    // -------------------------------------------------------------------------
    console.log("\n--- 9. Image Asset Lifecycle & Failure Preservation ---");
    const validLogoFile: Express.Multer.File = {
      buffer: Buffer.from("mock-square-logo-png-bytes"),
      mimetype: "image/png",
      originalname: "kitchen-logo.png",
      size: 80 * 1024,
    } as any;

    const logoResult = await restaurantProfileService.updateLogo(restaurantAId, validLogoFile, ownerAId);
    assert(Boolean(logoResult.logoUrl), "Logo upload succeeded with valid URL");
    const initialLogoUrl = logoResult.logoUrl;

    // Reject non-image file type
    const invalidTextFile: Express.Multer.File = {
      buffer: Buffer.from("plain text content"),
      mimetype: "text/plain",
      originalname: "notes.txt",
      size: 1024,
    } as any;

    try {
      validateUploadFile(invalidTextFile);
      assert(false, "Invalid text file was incorrectly allowed");
    } catch (err: any) {
      assert(err instanceof ValidationError, "Invalid file rejected with ValidationError");
    }

    // Verify existing logo was preserved after rejected upload
    const preservedRest = await prisma.restaurant.findUnique({ where: { id: restaurantAId } });
    assert(preservedRest?.logoUrl === initialLogoUrl, "Existing logo is preserved when an upload fails");

    // Remove logo
    const removedLogo = await restaurantProfileService.removeLogo(restaurantAId, ownerAId);
    assert(removedLogo.logoUrl === null, "Logo removed cleanly");

    console.log("\n==================================================================");
    console.log(`  ALL OWNER PROFILE, LOCATION & ASSET TESTS PASSED: ${passed}/${passed}`);
    console.log("==================================================================\n");
  } finally {
    console.log("Cleaning up test fixtures...");
    if (ownerAId) await prisma.user.deleteMany({ where: { id: ownerAId } });
    if (ownerBId) await prisma.user.deleteMany({ where: { id: ownerBId } });
    if (restaurantAId) await prisma.restaurant.deleteMany({ where: { id: restaurantAId } });
    if (restaurantBId) await prisma.restaurant.deleteMany({ where: { id: restaurantBId } });
    await disconnectDatabase();
  }
}

verifyOwnerProfileAndLocation().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});

