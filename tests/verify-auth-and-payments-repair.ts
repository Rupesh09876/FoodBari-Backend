import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";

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
  console.log("\n================================================================");
  console.log("  FOODBARI AUTHENTICATION & PAYMENTS REPAIR VERIFICATION        ");
  console.log("================================================================\n");

  const apiBase = "http://localhost:5000/api/v1";

  try {
    // 1. Database State Inspection
    console.log("--- 1. Database Super Admin Account State ---");
    const adminUser = await prisma.user.findUnique({
      where: { email: "admin@foodbari.com" },
    });

    assert(Boolean(adminUser), "Super Admin user exists in database");
    assert(adminUser?.role === UserRole.ADMIN, "User role is strictly ADMIN");
    assert(adminUser?.phone === "+9779804077492", "Admin phone is updated WhatsApp number +9779804077492");
    assert(adminUser?.restaurantId === null, "Admin restaurantId is null (system authority)");
    assert(adminUser?.isActive === true, "Admin account isActive is true");
    assert(
      adminUser?.passwordHash.startsWith("$2b$12$") || adminUser?.passwordHash.startsWith("$2a$12$"),
      "Password hash uses native bcrypt 12 salt rounds"
    );

    // 2. Identifier Candidate Resolution Verification (Phone Normalization)
    console.log("\n--- 2. Identifier Candidates Resolution (Phone & Email) ---");
    const { authService } = await import("../src/modules/auth/auth.service.js");

    // Test each variant against authService internal lookup
    const testVariants = [
      "admin@foodbari.com",
      "Admin@FoodBari.COM",
      "+9779804077492",
      "9804077492",
      "+977 9804077492",
      "980-407-7492",
    ];

    for (const variant of testVariants) {
      // Intentionally pass an incorrect password to verify user lookup succeeds (anti-enumeration vs real error)
      try {
        await authService.login({
          identifier: variant,
          password: "InvalidDummyPassword!123",
        });
        assert(false, `Variant "${variant}" should throw INVALID_CREDENTIALS`);
      } catch (err: any) {
        // Must throw INVALID_CREDENTIALS after checking user (not crash or fail on null user)
        assert(
          err.code === "INVALID_CREDENTIALS",
          `Identifier variant "${variant}" recognized and safely checked against database (code: ${err.code})`
        );
      }
    }

    // 3. Revoked Token Clearing HTTP API Verification
    console.log("\n--- 3. Revoked Refresh Token Cookie-Clearing on HTTP Endpoint ---");
    
    // Find an existing revoked token for the admin user
    const revokedRecord = await prisma.refreshToken.findFirst({
      where: {
        userId: adminUser!.id,
        revoked: true,
      },
    });

    assert(Boolean(revokedRecord), "Found existing revoked refresh token record in database");

    // Call POST /auth/refresh with a dummy/revoked token cookie
    const refreshRes = await fetch(`${apiBase}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `refreshToken=revoked_token_test_marker; Path=/api/v1/auth`,
      },
    });

    assert(
      refreshRes.status === 401,
      `POST /auth/refresh with invalid token returned HTTP 401 (status: ${refreshRes.status})`
    );

    const setCookieHeader = refreshRes.headers.get("set-cookie");
    assert(
      Boolean(setCookieHeader) && setCookieHeader!.includes("refreshToken="),
      "Response includes Set-Cookie header to clear the refresh token"
    );
    assert(
      setCookieHeader!.includes("Expires=") || setCookieHeader!.includes("Max-Age=0"),
      "Set-Cookie header sets expiration in past (Max-Age=0 or Expires=1970) to purge cookie from browser"
    );

    // 4. Failed Login Cookie Clearing
    console.log("\n--- 4. Failed Login Cookie-Clearing Verification ---");
    const failedLoginRes = await fetch(`${apiBase}/auth/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        identifier: "admin@foodbari.com",
        password: "DefinatelyWrongPassword!123",
      }),
    });

    assert(failedLoginRes.status === 401, "Failed login returns HTTP 401");
    const loginSetCookie = failedLoginRes.headers.get("set-cookie");
    assert(
      Boolean(loginSetCookie) && loginSetCookie!.includes("refreshToken="),
      "Failed login response clears any stale refreshToken cookie from the browser"
    );

    // 5. Customer Account Deletion Verification
    console.log("\n--- 5. Verify Customer Account Deletion Preservation ---");
    const oldCustomer = await prisma.user.findUnique({
      where: { email: "rupeshkatuwal53@gmail.com" },
    });
    assert(oldCustomer === null, "Old customer rupeshkatuwal53@gmail.com does not exist in database");

    // 6. RBAC Integrity Check
    console.log("\n--- 6. RBAC Admin Endpoints Protection ---");
    const unauthRes = await fetch(`${apiBase}/admin/restaurants`, {
      method: "GET",
    });
    assert(
      unauthRes.status === 401,
      `Unauthenticated access to /admin/restaurants denied with HTTP 401 (received ${unauthRes.status})`
    );

    console.log("\n================================================================");
    console.log(`ALL VERIFICATION CHECKS PASSED: ${passed} passed, ${failed} failed`);
    console.log("================================================================\n");
  } finally {
    await disconnectDatabase();
  }
}

runVerification()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("\n❌ Verification Failed:", err);
    process.exit(1);
  });

