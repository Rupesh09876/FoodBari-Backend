import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { restaurantProfileService } from "../src/modules/restaurant/restaurant.profile.service.js";
import { menuService } from "../src/modules/menu/menu.service.js";
import { publicRestaurantService } from "../src/modules/restaurant/public.restaurant.service.js";
import { validateUploadFile } from "../src/utils/storage.js";
import { ValidationError, ForbiddenError } from "../src/utils/errors.js";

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

async function verifyRestaurantImageManagement(): Promise<void> {
  console.log("\n==================================================================");
  console.log("  VERIFY RESTAURANT BRANDING & MENU FOOD IMAGE MANAGEMENT         ");
  console.log("==================================================================\n");

  // Ensure mock storage mode is active for tests
  process.env.STORAGE_MOCK = "true";

  let restaurantAId: string | null = null;
  let restaurantBId: string | null = null;
  let ownerAId: string | null = null;
  let ownerBId: string | null = null;
  let categoryAId: string | null = null;
  let menuItemAId: string | null = null;

  try {
    // -------------------------------------------------------------------------
    // 1. Setup Test Fixtures (2 Restaurants with separate Owners)
    // -------------------------------------------------------------------------
    console.log("--- 1. Fixture Setup: Creating Two Distinct Restaurants ---");
    const testStamp = Date.now();

    const restA = await prisma.restaurant.create({
      data: {
        name: `Himalayan Spice ${testStamp}`,
        slug: `himalayan-spice-${testStamp}`,
        phone: `+9779811${Math.floor(100000 + Math.random() * 900000)}`,
        email: `spice.owner.${testStamp}@test.com`,
        district: "Kathmandu",
        addressLine: "Lazimpat Road",
        latitude: 27.72,
        longitude: 85.32,
        maxDeliveryRadiusKm: 10,
        deliveryCharge: 50,
      },
    });
    restaurantAId = restA.id;

    const userA = await prisma.user.create({
      data: {
        email: `spice.owner.${testStamp}@test.com`,
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz123456", // dummy
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: restA.id,
        phone: restA.phone,
        isActive: true,
      },
    });
    ownerAId = userA.id;

    const restB = await prisma.restaurant.create({
      data: {
        name: `Pokhara Delights ${testStamp}`,
        slug: `pokhara-delights-${testStamp}`,
        phone: `+9779822${Math.floor(100000 + Math.random() * 900000)}`,
        email: `pokhara.owner.${testStamp}@test.com`,
        district: "Lalitpur",
        addressLine: "Pulchowk",
        latitude: 27.68,
        longitude: 85.31,
        maxDeliveryRadiusKm: 5,
        deliveryCharge: 40,
      },
    });
    restaurantBId = restB.id;

    const userB = await prisma.user.create({
      data: {
        email: `pokhara.owner.${testStamp}@test.com`,
        passwordHash: "$2b$10$abcdefghijklmnopqrstuvwxyz123456",
        role: UserRole.RESTAURANT_OWNER,
        restaurantId: restB.id,
        phone: restB.phone,
        isActive: true,
      },
    });
    ownerBId = userB.id;

    // Create a Menu Category and Dish for Restaurant A
    const catA = await prisma.category.create({
      data: {
        restaurantId: restA.id,
        name: "Signature Momos",
        displayOrder: 1,
      },
    });
    categoryAId = catA.id;

    const dishA = await prisma.menuItem.create({
      data: {
        restaurantId: restA.id,
        categoryId: catA.id,
        name: "Steam Chicken Momo",
        price: 250,
        description: "Freshly steamed dumplings served with spicy sesame chutney",
        isAvailable: true,
      },
    });
    menuItemAId = dishA.id;

    assert(Boolean(restaurantAId && restaurantBId && menuItemAId), "Test fixtures initialized successfully");

    // -------------------------------------------------------------------------
    // 2. File Validation Unit Tests
    // -------------------------------------------------------------------------
    console.log("\n--- 2. Storage File Validation Checks ---");
    // 2a: Valid images should pass
    const validJpg: Express.Multer.File = {
      buffer: Buffer.from("fake-jpg-content"),
      mimetype: "image/jpeg",
      originalname: "banner.jpg",
      size: 1024 * 1024, // 1MB
    } as any;
    validateUploadFile(validJpg);
    assert(true, "Valid JPEG within size limit is accepted");

    const validWebp: Express.Multer.File = {
      buffer: Buffer.from("fake-webp-content"),
      mimetype: "image/webp",
      originalname: "logo.webp",
      size: 500 * 1024,
    } as any;
    validateUploadFile(validWebp);
    assert(true, "Valid WebP within size limit is accepted");

    // 2b: Disallowed mime types must be rejected
    try {
      const pdfFile: Express.Multer.File = {
        buffer: Buffer.from("%PDF-1.4"),
        mimetype: "application/pdf",
        originalname: "menu.pdf",
        size: 1024,
      } as any;
      validateUploadFile(pdfFile);
      assert(false, "PDF file was incorrectly accepted");
    } catch (err: any) {
      assert(err instanceof ValidationError, "Non-image MIME type (PDF) was rejected with ValidationError");
    }

    // 2c: Exceeding 5MB limit must be rejected
    try {
      const hugeFile: Express.Multer.File = {
        buffer: Buffer.alloc(6 * 1024 * 1024),
        mimetype: "image/png",
        originalname: "huge.png",
        size: 6 * 1024 * 1024,
      } as any;
      validateUploadFile(hugeFile);
      assert(false, "File exceeding 5MB was incorrectly accepted");
    } catch (err: any) {
      assert(err instanceof ValidationError, "File exceeding 5MB was rejected with ValidationError");
    }

    // -------------------------------------------------------------------------
    // 3. Restaurant Logo Upload, Verification & Removal
    // -------------------------------------------------------------------------
    console.log("\n--- 3. Restaurant Logo Lifecycle (Upload -> Verify -> Remove) ---");
    const logoFile: Express.Multer.File = {
      buffer: Buffer.from("mock-square-logo-bytes"),
      mimetype: "image/png",
      originalname: "restaurant-logo.png",
      size: 120 * 1024,
    } as any;

    const logoResult = await restaurantProfileService.updateLogo(restaurantAId, logoFile, ownerAId);
    assert(Boolean(logoResult.logoUrl), "Logo upload returned valid logoUrl");
    assert(Boolean(logoResult.logoStorageId), "Logo upload returned valid logoStorageId");

    // Check DB persistence
    const dbRestWithLogo = await prisma.restaurant.findUnique({ where: { id: restaurantAId } });
    assert(dbRestWithLogo?.logoUrl === logoResult.logoUrl, "Database restaurant logoUrl matches upload result");
    assert(dbRestWithLogo?.logoStorageId === logoResult.logoStorageId, "Database restaurant logoStorageId matches upload result");

    // Replace logo with a new one
    const replaceLogoFile: Express.Multer.File = {
      buffer: Buffer.from("mock-new-logo-bytes"),
      mimetype: "image/jpeg",
      originalname: "new-logo.jpg",
      size: 150 * 1024,
    } as any;
    const replacedLogo = await restaurantProfileService.updateLogo(restaurantAId, replaceLogoFile, ownerAId);
    assert(replacedLogo.logoUrl !== logoResult.logoUrl, "Replacing logo generated a new asset URL");

    // Remove logo
    const removedLogo = await restaurantProfileService.removeLogo(restaurantAId, ownerAId);
    assert(removedLogo.logoUrl === null, "removeLogo set logoUrl to null in response");
    assert(removedLogo.logoStorageId === null, "removeLogo set logoStorageId to null in response");

    const dbRestAfterLogoRemoval = await prisma.restaurant.findUnique({ where: { id: restaurantAId } });
    assert(dbRestAfterLogoRemoval?.logoUrl === null, "Database confirms logoUrl is null");
    assert(dbRestAfterLogoRemoval?.logoStorageId === null, "Database confirms logoStorageId is null");

    // -------------------------------------------------------------------------
    // 4. Restaurant 16:9 Cover Banner Lifecycle (Upload -> Verify -> Remove)
    // -------------------------------------------------------------------------
    console.log("\n--- 4. Restaurant Cover Banner Lifecycle ---");
    const coverFile: Express.Multer.File = {
      buffer: Buffer.from("mock-16-9-banner-bytes"),
      mimetype: "image/jpeg",
      originalname: "cover-banner.jpg",
      size: 800 * 1024,
    } as any;

    const coverResult = await restaurantProfileService.updateCover(restaurantAId, coverFile, ownerAId);
    assert(Boolean(coverResult.coverImageUrl), "Cover upload returned valid coverImageUrl");
    assert(Boolean(coverResult.coverImageStorageId), "Cover upload returned valid coverImageStorageId");

    const dbRestWithCover = await prisma.restaurant.findUnique({ where: { id: restaurantAId } });
    assert(dbRestWithCover?.coverImageUrl === coverResult.coverImageUrl, "Database coverImageUrl matches upload result");

    // Remove cover
    const removedCover = await restaurantProfileService.removeCover(restaurantAId, ownerAId);
    assert(removedCover.coverImageUrl === null, "removeCover set coverImageUrl to null");
    assert(removedCover.coverImageStorageId === null, "removeCover set coverImageStorageId to null");

    // -------------------------------------------------------------------------
    // 5. Menu Item Food Image Lifecycle (Upload -> Verify -> Remove)
    // -------------------------------------------------------------------------
    console.log("\n--- 5. Menu Item Food Image Lifecycle ---");
    const foodImageFile: Express.Multer.File = {
      buffer: Buffer.from("mock-momo-photo-bytes"),
      mimetype: "image/jpeg",
      originalname: "chicken-momo.jpg",
      size: 450 * 1024,
    } as any;

    const itemImageResult = await menuService.uploadItemImage(
      menuItemAId,
      restaurantAId,
      foodImageFile,
      ownerAId
    );
    assert(Boolean(itemImageResult.imageUrl), "Dish image upload returned valid imageUrl");
    assert(Boolean(itemImageResult.imageStorageId), "Dish image upload returned valid imageStorageId");

    const dbItemWithImage = await prisma.menuItem.findUnique({ where: { id: menuItemAId } });
    assert(dbItemWithImage?.imageUrl === itemImageResult.imageUrl, "Database menuItem imageUrl matches upload result");
    assert(dbItemWithImage?.imageStorageId === itemImageResult.imageStorageId, "Database menuItem imageStorageId matches upload result");

    // Remove Dish Image
    const removedItemImage = await menuService.removeItemImage(
      menuItemAId,
      restaurantAId,
      ownerAId
    );
    assert(removedItemImage.imageUrl === null, "removeItemImage set imageUrl to null");
    assert(removedItemImage.imageStorageId === null, "removeItemImage set imageStorageId to null");

    // -------------------------------------------------------------------------
    // 6. Tenant Isolation Verification
    // -------------------------------------------------------------------------
    console.log("\n--- 6. Tenant Isolation: Cross-Restaurant Tampering Prevention ---");
    // Owner B cannot modify Restaurant A's menu item image
    try {
      await menuService.uploadItemImage(
        menuItemAId,
        restaurantBId, // Attempting to manage Restaurant A's dish using Restaurant B context
        foodImageFile,
        ownerBId
      );
      assert(false, "Cross-tenant menu image tampering was incorrectly permitted");
    } catch (err: any) {
      assert(
        err.message.includes("not found") || err.message.includes("does not belong"),
        "Cross-tenant menu image tampering was strictly rejected"
      );
    }

    // -------------------------------------------------------------------------
    // 7. Public API Visibility Verification
    // -------------------------------------------------------------------------
    console.log("\n--- 7. Public Customer API Visibility ---");
    // Re-upload logo and cover for Restaurant A
    await restaurantProfileService.updateLogo(restaurantAId, logoFile, ownerAId);
    await restaurantProfileService.updateCover(restaurantAId, coverFile, ownerAId);
    await menuService.uploadItemImage(menuItemAId, restaurantAId, foodImageFile, ownerAId);

    // Fetch public restaurant by slug
    const publicRest = await publicRestaurantService.getPublicRestaurantBySlug(restA.slug);
    assert(Boolean(publicRest.logoUrl), "Public getRestaurantBySlug returns logoUrl");
    assert(Boolean(publicRest.coverImageUrl), "Public getRestaurantBySlug returns coverImageUrl");

    // Fetch public menu items
    const publicMenu = await publicRestaurantService.getPublicRestaurantMenuItems(restA.slug, {});
    const publishedDish = publicMenu.menuItems.find((m: any) => m.id === menuItemAId);
    assert(Boolean(publishedDish?.imageUrl), "Public getRestaurantMenuItems returns dish imageUrl");

    console.log("\n==================================================================");
    console.log(`  ALL RESTAURANT BRANDING & MENU IMAGE TESTS PASSED: ${passed}/${passed}`);
    console.log("==================================================================\n");
  } finally {
    // Clean up test records
    console.log("Cleaning up test fixtures...");
    if (menuItemAId) await prisma.menuItem.deleteMany({ where: { id: menuItemAId } });
    if (categoryAId) await prisma.category.deleteMany({ where: { id: categoryAId } });
    if (ownerAId) await prisma.user.deleteMany({ where: { id: ownerAId } });
    if (ownerBId) await prisma.user.deleteMany({ where: { id: ownerBId } });
    if (restaurantAId) await prisma.restaurant.deleteMany({ where: { id: restaurantAId } });
    if (restaurantBId) await prisma.restaurant.deleteMany({ where: { id: restaurantBId } });
    await disconnectDatabase();
  }
}

verifyRestaurantImageManagement().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
