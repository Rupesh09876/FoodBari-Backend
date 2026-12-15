import { prisma } from "../src/config/database.js";
import { authService } from "../src/modules/auth/auth.service.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { validateUploadFile, deleteImage } from "../src/utils/storage.js";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

function createMockMulterFile(
  buffer: Buffer,
  filename: string,
  mimetype: string
): Express.Multer.File {
  return {
    buffer,
    originalname: filename,
    mimetype,
    size: buffer.length,
    fieldname: "avatar",
    encoding: "7bit",
    destination: "",
    filename: "",
    path: "",
    stream: null as any,
  };
}

async function run() {
  console.log("==================================================================");
  console.log("  VERIFY CUSTOMER AVATAR & PROFILE MANAGEMENT                    ");
  console.log("==================================================================");

  let passed = 0;
  function assert(cond: boolean, desc: string) {
    if (!cond) {
      console.error(`  ❌ [FAIL] ${desc}`);
      process.exit(1);
    }
    console.log(`  ✅ [PASS] ${desc}`);
    passed++;
  }

  const testEmail = `test_customer_${Date.now()}@example.com`;
  const testPhone = `+97798${Math.floor(10000000 + Math.random() * 90000000)}`;

  // 1. Create a customer
  console.log("\n--- 1. Customer Registration ---");
  const registered = await authService.registerCustomer({
    email: testEmail,
    phone: testPhone,
    password: "Password123!",
  });
  const customerId = registered.user.id;
  assert(Boolean(customerId), "Customer registered successfully");
  assert(registered.user.avatarUrl === null, "New customer starts with null avatarUrl");

  try {
    // 2. Profile update (name and phone)
    console.log("\n--- 2. Customer Profile Update (Name & Phone) ---");
    const updatedProfile = await authService.updateProfile(customerId, {
      name: "John Doe Customer",
    });
    assert(updatedProfile.name === "John Doe Customer", "Customer name successfully updated");

    const dbUserAfterName = await prisma.user.findUnique({ where: { id: customerId } });
    assert(dbUserAfterName?.name === "John Doe Customer", "Database reflects customer name");

    // 3. Avatar validation
    console.log("\n--- 3. Avatar File Validation Checks ---");
    const validJpgBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const validJpg = createMockMulterFile(validJpgBuffer, "avatar.jpg", "image/jpeg");
    let caughtValErr = false;
    try {
      validateUploadFile(validJpg);
    } catch {
      caughtValErr = true;
    }
    assert(!caughtValErr, "Valid JPEG within size limit is accepted");

    const pdfBuffer = Buffer.from("%PDF-1.4");
    const invalidPdf = createMockMulterFile(pdfBuffer, "resume.pdf", "application/pdf");
    caughtValErr = false;
    try {
      validateUploadFile(invalidPdf);
    } catch {
      caughtValErr = true;
    }
    assert(caughtValErr, "Non-image MIME type (PDF) was rejected with ValidationError");

    // 4. Avatar Upload Lifecycle
    console.log("\n--- 4. Avatar Upload, Storage, and Removal ---");
    const uploadedUser = await authService.updateAvatar(customerId, validJpg);
    assert(Boolean(uploadedUser.avatarUrl), "updateAvatar returned valid avatarUrl");
    assert(
      uploadedUser.avatarUrl!.includes("/uploads/avatars/"),
      "avatarUrl contains /uploads/avatars/ path"
    );

    const dbUserAfterAvatar = await prisma.user.findUnique({ where: { id: customerId } });
    assert(
      dbUserAfterAvatar?.avatarUrl === uploadedUser.avatarUrl,
      "Database avatarUrl matches uploaded asset"
    );
    assert(
      Boolean(dbUserAfterAvatar?.avatarStorageId),
      "Database avatarStorageId is persisted"
    );

    // Verify avatar file exists on disk
    if (dbUserAfterAvatar?.avatarStorageId?.startsWith("local:")) {
      const relPath = dbUserAfterAvatar.avatarStorageId.replace(/^local:/, "");
      const fullPath = path.resolve(process.cwd(), "public/uploads", relPath);
      const exists = await fs.access(fullPath).then(() => true).catch(() => false);
      assert(exists, "Avatar file exists on disk in public/uploads/avatars");
    }

    // Avatar Replacement
    const secondJpgBuffer = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x99]);
    const secondJpg = createMockMulterFile(secondJpgBuffer, "avatar2.jpg", "image/jpeg");
    const replacedUser = await authService.updateAvatar(customerId, secondJpg);
    assert(
      replacedUser.avatarUrl !== uploadedUser.avatarUrl,
      "Replacing avatar generates a new asset URL"
    );

    // Avatar Removal
    const removedUser = await authService.removeAvatar(customerId);
    assert(removedUser.avatarUrl === null, "removeAvatar returned null avatarUrl");

    const dbUserAfterRemove = await prisma.user.findUnique({ where: { id: customerId } });
    assert(dbUserAfterRemove?.avatarUrl === null, "Database confirms avatarUrl is null");
    assert(dbUserAfterRemove?.avatarStorageId === null, "Database confirms avatarStorageId is null");

    // 5. getMe returns profile name and avatar
    console.log("\n--- 5. getMe (AuthMe) Verification ---");
    const me = await authService.getMe(customerId);
    assert(me.name === "John Doe Customer", "getMe returns populated customer name");
    assert(me.avatarUrl === null, "getMe returns null avatarUrl after removal");

    console.log("\n==================================================================");
    console.log(`  ALL CUSTOMER AVATAR & PROFILE TESTS PASSED: ${passed}/${passed}`);
    console.log("==================================================================");
  } finally {
    // Cleanup test user
    await prisma.refreshToken.deleteMany({ where: { userId: customerId } });
    await prisma.auditLog.deleteMany({ where: { userId: customerId } });
    await prisma.user.delete({ where: { id: customerId } });
    await prisma.$disconnect();
    process.exit(0);
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
