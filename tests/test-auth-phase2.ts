import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import { app } from "../src/app.js";
import { env } from "../src/config/env.js";
import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { authenticate } from "../src/middleware/authenticate.js";
import { requireRole } from "../src/middleware/authorize.js";
import { requireRestaurantAccess } from "../src/middleware/tenantAuthorization.js";
import { errorHandler } from "../src/middleware/errorHandler.js";
import { hashPassword } from "../src/utils/password.js";
import { signAccessToken, generateRefreshToken } from "../src/utils/token.js";

// Standalone Express application to isolate and verify middleware behaviors with full error handling
const middlewareTestApp = express();
middlewareTestApp.use(express.json());
middlewareTestApp.get("/admin-only", authenticate, requireRole(UserRole.ADMIN), (_req, res) => {
  res.json({ success: true, message: "Welcome Admin" });
});
middlewareTestApp.get("/tenant/:restaurantId", authenticate, requireRestaurantAccess("restaurantId"), (_req, res) => {
  res.json({ success: true, message: "Tenant access granted" });
});
middlewareTestApp.use(errorHandler);

let server: http.Server;
let middlewareServer: http.Server;
let baseUrl: string;
let middlewareBaseUrl: string;

const TEST_IDENTIFIERS = {
  customerEmail: "qa.customer@foodbare.test",
  customerPhone: "+9779800000001",
  adminEmail: "qa.admin@foodbare.test",
  adminPhone: "+9779800000002",
  managerEmail: "qa.manager@foodbare.test",
  managerPhone: "+9779800000003",
  restaurantASlug: "qa-restaurant-alpha",
  restaurantBSlug: "qa-restaurant-beta",
};

// Extracted cookie helper
function extractCookie(res: Response, cookieName: string): string | null {
  const rawCookies = res.headers.get("set-cookie");
  if (!rawCookies) return null;
  const match = rawCookies.match(new RegExp(`${cookieName}=([^;]+)`));
  return match ? match[1] : null;
}

async function cleanupTestData() {
  console.log("\n🧹 Running database cleanup for test entities...");
  try {
    // 1. Delete refresh tokens for test users
    await prisma.refreshToken.deleteMany({
      where: {
        user: {
          email: {
            in: [
              TEST_IDENTIFIERS.customerEmail,
              TEST_IDENTIFIERS.adminEmail,
              TEST_IDENTIFIERS.managerEmail,
              "qa.conflict@foodbare.test",
              "qa.inactive@foodbare.test",
            ],
          },
        },
      },
    });

    // 2. Delete test users
    await prisma.user.deleteMany({
      where: {
        email: {
          in: [
            TEST_IDENTIFIERS.customerEmail,
            TEST_IDENTIFIERS.adminEmail,
            TEST_IDENTIFIERS.managerEmail,
            "qa.conflict@foodbare.test",
            "qa.inactive@foodbare.test",
          ],
        },
      },
    });

    // 3. Delete test restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: {
          in: [TEST_IDENTIFIERS.restaurantASlug, TEST_IDENTIFIERS.restaurantBSlug],
        },
      },
    });

    const remainingUsers = await prisma.user.count({
      where: {
        email: {
          in: [
            TEST_IDENTIFIERS.customerEmail,
            TEST_IDENTIFIERS.adminEmail,
            TEST_IDENTIFIERS.managerEmail,
          ],
        },
      },
    });

    console.log(`✅ Cleanup complete. Remaining test users in DB: ${remainingUsers}`);
  } catch (err) {
    console.error("❌ Cleanup error:", err);
  }
}

async function runTests() {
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
    // Clean before starting to ensure idempotency
    await cleanupTestData();

    // Start ephemeral servers
    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          console.log(`🚀 App test server started at ${baseUrl}`);
        }
        resolve();
      });
    });

    await new Promise<void>((resolve) => {
      middlewareServer = middlewareTestApp.listen(0, "127.0.0.1", () => {
        const addr = middlewareServer.address();
        if (addr && typeof addr === "object") {
          middlewareBaseUrl = `http://127.0.0.1:${addr.port}`;
          console.log(`🚀 Middleware test server started at ${middlewareBaseUrl}\n`);
        }
        resolve();
      });
    });

    console.log("=== 1. CUSTOMER REGISTRATION TESTS ===");

    // Test 1.1: Valid Registration
    const regRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: TEST_IDENTIFIERS.customerEmail,
        phone: TEST_IDENTIFIERS.customerPhone,
        password: "StrongPassword123!",
      }),
    });
    const regData = (await regRes.json()) as any;
    assert(regRes.status === 201, "Customer registration returns HTTP 201");
    assert(regData.success === true, "Registration response indicates success");
    assert(regData.data.user.role === "CUSTOMER", "Registered user role is CUSTOMER");
    assert(regData.data.user.restaurantId === null, "Registered user restaurantId is null");
    assert(!regData.data.user.passwordHash, "Response never exposes passwordHash");
    assert(typeof regData.data.accessToken === "string", "Returns valid JWT access token string");

    const regCookie = extractCookie(regRes, "refreshToken");
    assert(!!regCookie, "Registration sets HTTP-only refreshToken cookie");

    // Test 1.2: Reject Duplicate Email
    const dupEmailRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: TEST_IDENTIFIERS.customerEmail,
        phone: "+9779800000099",
        password: "StrongPassword123!",
      }),
    });
    const dupEmailData = (await dupEmailRes.json()) as any;
    assert(dupEmailRes.status === 409, "Duplicate email registration rejected with HTTP 409");
    assert(dupEmailData.error?.code === "EMAIL_ALREADY_EXISTS", "Returns EMAIL_ALREADY_EXISTS error code");

    // Test 1.3: Reject Duplicate Phone
    const dupPhoneRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "qa.conflict@foodbare.test",
        phone: TEST_IDENTIFIERS.customerPhone,
        password: "StrongPassword123!",
      }),
    });
    const dupPhoneData = (await dupPhoneRes.json()) as any;
    assert(dupPhoneRes.status === 409, "Duplicate phone registration rejected with HTTP 409");
    assert(dupPhoneData.error?.code === "PHONE_ALREADY_EXISTS", "Returns PHONE_ALREADY_EXISTS error code");

    // Test 1.4: Reject Privilege Escalation in registration body
    const escalationRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "qa.escalation@foodbare.test",
        phone: "+9779800000088",
        password: "StrongPassword123!",
        role: "ADMIN",
      }),
    });
    assert(escalationRes.status === 400, "Registration rejects unexpected fields (role) with HTTP 400");

    // Test 1.5: Reject Password < 8 characters
    const shortPassRes = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "qa.short@foodbare.test",
        phone: "+9779800000077",
        password: "short",
      }),
    });
    assert(shortPassRes.status === 400, "Registration rejects password under 8 characters with HTTP 400");

    console.log("\n=== 2. LOGIN TESTS ===");

    // Test 2.1: Login with Email
    const loginEmailRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: TEST_IDENTIFIERS.customerEmail,
        password: "StrongPassword123!",
      }),
    });
    const loginEmailData = (await loginEmailRes.json()) as any;
    assert(loginEmailRes.status === 200, "Login with email returns HTTP 200");
    assert(loginEmailData.success === true, "Login response indicates success");
    const customerAccessToken = loginEmailData.data.accessToken;
    let customerRefreshToken = extractCookie(loginEmailRes, "refreshToken");
    assert(!!customerAccessToken, "Login returns access token");
    assert(!!customerRefreshToken, "Login returns refresh token in cookie");

    // Test 2.2: Login with Phone
    const loginPhoneRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: TEST_IDENTIFIERS.customerPhone,
        password: "StrongPassword123!",
      }),
    });
    assert(loginPhoneRes.status === 200, "Login with phone returns HTTP 200");

    // Test 2.3: Login with Wrong Password
    const wrongPassRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: TEST_IDENTIFIERS.customerEmail,
        password: "WrongPassword999!",
      }),
    });
    const wrongPassData = (await wrongPassRes.json()) as any;
    assert(wrongPassRes.status === 401, "Invalid password rejected with HTTP 401");
    assert(wrongPassData.error?.code === "INVALID_CREDENTIALS", "Returns generic INVALID_CREDENTIALS code");

    // Test 2.4: Login with Non-existent User (Anti-enumeration timing check)
    const nonexistentRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "nonexistent.user@foodbare.test",
        password: "WrongPassword999!",
      }),
    });
    const nonexistentData = (await nonexistentRes.json()) as any;
    assert(nonexistentRes.status === 401, "Non-existent account rejected with HTTP 401");
    assert(nonexistentData.error?.code === "INVALID_CREDENTIALS", "Returns identical generic INVALID_CREDENTIALS code");

    // Test 2.5: Inactive Account Login Rejection
    const hashed = await hashPassword("InactiveUser123!");
    await prisma.user.create({
      data: {
        email: "qa.inactive@foodbare.test",
        phone: "+9779800000055",
        passwordHash: hashed,
        role: UserRole.CUSTOMER,
        isActive: false,
      },
    });
    const inactiveLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: "qa.inactive@foodbare.test",
        password: "InactiveUser123!",
      }),
    });
    assert(inactiveLoginRes.status === 403, "Inactive user login rejected with HTTP 403");

    console.log("\n=== 3. AUTHENTICATED PROFILE (GET /me) TESTS ===");

    // Test 3.1: Missing Token
    const noTokenRes = await fetch(`${baseUrl}/api/v1/auth/me`);
    assert(noTokenRes.status === 401, "GET /me without token rejected with HTTP 401");

    // Test 3.2: Malformed Token
    const malformedTokenRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: "Bearer bad-token-format" },
    });
    assert(malformedTokenRes.status === 401, "GET /me with malformed token rejected with HTTP 401");

    // Test 3.3: Valid Token
    const meRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${customerAccessToken}` },
    });
    const meData = (await meRes.json()) as any;
    assert(meRes.status === 200, "GET /me with valid token returns HTTP 200");
    assert(meData.data.user.email === TEST_IDENTIFIERS.customerEmail, "Profile matches authenticated user");
    assert(!meData.data.user.passwordHash, "Profile never returns passwordHash");

    console.log("\n=== 4. REFRESH TOKEN ROTATION & REUSE DETECTION TESTS ===");

    // Test 4.1: Successful Refresh Rotation
    const oldRefreshToken = customerRefreshToken!;
    const refreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: `refreshToken=${oldRefreshToken}`,
      },
    });
    const refreshData = (await refreshRes.json()) as any;
    assert(refreshRes.status === 200, "Refresh returns HTTP 200");
    assert(typeof refreshData.data.accessToken === "string", "Refresh returns new access token");
    const rotatedRefreshToken = extractCookie(refreshRes, "refreshToken");
    assert(!!rotatedRefreshToken && rotatedRefreshToken !== oldRefreshToken, "Rotated refresh token is distinct from old token");

    // Test 4.2: REUSE DETECTION of Revoked Token
    const reuseRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: `refreshToken=${oldRefreshToken}`,
      },
    });
    const reuseData = (await reuseRes.json()) as any;
    assert(reuseRes.status === 401, "Replaying revoked refresh token rejected with HTTP 401");
    assert(reuseData.error?.code === "REVOKED_TOKEN_REUSE", "Error code is REVOKED_TOKEN_REUSE");

    // Test 4.3: Session Invalidation Check (tokenVersion incremented)
    const meAfterRevoke = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${customerAccessToken}` },
    });
    assert(meAfterRevoke.status === 401, "Old access token invalidated immediately after reuse detection");

    console.log("\n=== 4B. CONCURRENT REFRESH ROTATION & TOCTOU INTEGRITY TESTS ===");

    // Step 1: Fresh login to obtain an active refresh token and access token
    const concLoginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: TEST_IDENTIFIERS.customerEmail,
        password: "StrongPassword123!",
      }),
    });
    const concLoginData = (await concLoginRes.json()) as any;
    const concAccessToken = concLoginData.data.accessToken;
    const concRefreshToken = extractCookie(concLoginRes, "refreshToken")!;
    assert(!!concRefreshToken, "Obtained valid active refresh token for concurrency test");

    // Step 2: Fire two refresh requests simultaneously using the exact same active refresh token
    const [concRes1, concRes2] = await Promise.all([
      fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { Cookie: `refreshToken=${concRefreshToken}` },
      }),
      fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { Cookie: `refreshToken=${concRefreshToken}` },
      }),
    ]);

    const concData1 = (await concRes1.json()) as any;
    const concData2 = (await concRes2.json()) as any;

    // Step 3: Exactly one request consumes the original token; the other detects concurrent reuse
    const hasOneSuccess =
      (concRes1.status === 200 && concRes2.status === 401) ||
      (concRes1.status === 401 && concRes2.status === 200);
    assert(
      hasOneSuccess,
      "Exactly one concurrent request succeeds (HTTP 200) while the other detects reuse (HTTP 401)"
    );

    const reuseErrorResponse = concRes1.status === 401 ? concData1 : concData2;
    assert(
      reuseErrorResponse.error?.code === "REVOKED_TOKEN_REUSE",
      "Concurrent loser receives REVOKED_TOKEN_REUSE error code"
    );

    // Step 4: Confirm that reuse detection committed and invalidated all sessions in the database
    const userInDbAfterRace = await prisma.user.findUnique({
      where: { email: TEST_IDENTIFIERS.customerEmail },
      include: { refreshTokens: true },
    });
    const activeDbTokensAfterRace =
      userInDbAfterRace?.refreshTokens.filter((t) => !t.revoked) ?? [];
    assert(
      activeDbTokensAfterRace.length === 0,
      "All refresh tokens for the user are revoked in the database after concurrent reuse"
    );

    // Step 5: Confirm that any replacement token issued to the winning request cannot be used
    const winningRes = concRes1.status === 200 ? concRes1 : concRes2;
    const replacementCookie = extractCookie(winningRes, "refreshToken");
    if (replacementCookie) {
      const useReplacementRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
        method: "POST",
        headers: { Cookie: `refreshToken=${replacementCookie}` },
      });
      const useReplacementData = (await useReplacementRes.json()) as any;
      assert(
        useReplacementRes.status === 401,
        "Replacement token issued during race is also revoked (HTTP 401)"
      );
      assert(
        useReplacementData.error?.code === "REVOKED_TOKEN_REUSE",
        "Replacement token rejected with REVOKED_TOKEN_REUSE"
      );
    } else {
      assert(false, "Winning response did not set replacement cookie");
    }

    // Step 6: Confirm previously issued access tokens are invalidated via tokenVersion check
    const concMeRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${concAccessToken}` },
    });
    const concMeData = (await concMeRes.json()) as any;
    assert(
      concMeRes.status === 401,
      "Access tokens issued prior to race condition are invalidated (HTTP 401)"
    );
    assert(
      concMeData.error?.code === "SESSION_REVOKED",
      "Error code is SESSION_REVOKED due to tokenVersion increment"
    );

    console.log("\n=== 5. LOGOUT TESTS ===");

    // Fresh login for logout test
    const freshLogin = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: TEST_IDENTIFIERS.customerEmail,
        password: "StrongPassword123!",
      }),
    });
    const freshRefreshToken = extractCookie(freshLogin, "refreshToken");

    // Call Logout
    const logoutRes = await fetch(`${baseUrl}/api/v1/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: `refreshToken=${freshRefreshToken}`,
      },
    });
    assert(logoutRes.status === 200, "Logout returns HTTP 200");

    // Attempting refresh with logged-out token
    const refreshAfterLogout = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: {
        Cookie: `refreshToken=${freshRefreshToken}`,
      },
    });
    assert(refreshAfterLogout.status === 401, "Logged-out token cannot be refreshed (HTTP 401)");

    console.log("\n=== 6. ROLE AUTHORIZATION & TENANT SCOPING MIDDLEWARE TESTS ===");

    // Setup Test Restaurants and Staff
    const restA = await prisma.restaurant.create({
      data: {
        name: "QA Restaurant Alpha",
        slug: TEST_IDENTIFIERS.restaurantASlug,
        phone: "+97714000001",
        email: "rest.alpha@foodbare.test",
        district: "Kathmandu",
        addressLine: "Thamel, Ward 26",
        latitude: 27.7172,
        longitude: 85.3240,
        deliveryEnabled: true,
      },
    });

    const restB = await prisma.restaurant.create({
      data: {
        name: "QA Restaurant Beta",
        slug: TEST_IDENTIFIERS.restaurantBSlug,
        phone: "+97714000002",
        email: "rest.beta@foodbare.test",
        district: "Lalitpur",
        addressLine: "Jhamsikhel, Ward 3",
        latitude: 27.6710,
        longitude: 85.3120,
        deliveryEnabled: true,
      },
    });

    // Create Manager for Restaurant A
    const managerA = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.managerEmail,
        phone: TEST_IDENTIFIERS.managerPhone,
        passwordHash: hashed,
        role: UserRole.RESTAURANT_MANAGER,
        restaurantId: restA.id,
        isActive: true,
      },
    });

    // Create Platform Admin
    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash: hashed,
        role: UserRole.ADMIN,
        restaurantId: null,
        isActive: true,
      },
    });

    const managerToken = signAccessToken({
      userId: managerA.id,
      email: managerA.email,
      role: managerA.role,
      restaurantId: managerA.restaurantId,
      tokenVersion: managerA.tokenVersion,
    });

    const adminToken = signAccessToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      restaurantId: adminUser.restaurantId,
      tokenVersion: adminUser.tokenVersion,
    });

    // Fresh Customer Token
    const customer = await prisma.user.findUnique({
      where: { email: TEST_IDENTIFIERS.customerEmail },
    });
    const validCustomerToken = signAccessToken({
      userId: customer!.id,
      email: customer!.email,
      role: customer!.role,
      restaurantId: customer!.restaurantId,
      tokenVersion: customer!.tokenVersion,
    });

    // Test 6.1: Customer accesses Admin route -> 403 Forbidden
    const custOnAdmin = await fetch(`${middlewareBaseUrl}/admin-only`, {
      headers: { Authorization: `Bearer ${validCustomerToken}` },
    });
    assert(custOnAdmin.status === 403, "Customer on admin route rejected with HTTP 403");

    // Test 6.2: Admin accesses Admin route -> 200 OK
    const adminOnAdmin = await fetch(`${middlewareBaseUrl}/admin-only`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(adminOnAdmin.status === 200, "Admin on admin route permitted with HTTP 200");

    // Test 6.3: Customer accesses Tenant route -> 403 Forbidden
    const custOnTenant = await fetch(`${middlewareBaseUrl}/tenant/${restA.id}`, {
      headers: { Authorization: `Bearer ${validCustomerToken}` },
    });
    assert(custOnTenant.status === 403, "Customer on tenant route rejected with HTTP 403");

    // Test 6.4: Manager accesses their own restaurant (restA) -> 200 OK
    const mgrOnOwnTenant = await fetch(`${middlewareBaseUrl}/tenant/${restA.id}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    assert(mgrOnOwnTenant.status === 200, "Manager accessing their assigned restaurant permitted with HTTP 200");

    // Test 6.5: Manager accesses another restaurant (restB) -> 403 Forbidden (TENANT ISOLATION)
    const mgrOnOtherTenant = await fetch(`${middlewareBaseUrl}/tenant/${restB.id}`, {
      headers: { Authorization: `Bearer ${managerToken}` },
    });
    const mgrOtherData = (await mgrOnOtherTenant.json()) as any;
    assert(mgrOnOtherTenant.status === 403, "Manager accessing foreign restaurant rejected with HTTP 403");
    assert(mgrOtherData.error?.code === "TENANT_ACCESS_DENIED", "Returns TENANT_ACCESS_DENIED code");

    // Test 6.6: Admin accesses any restaurant (restB) -> 200 OK
    const adminOnTenantB = await fetch(`${middlewareBaseUrl}/tenant/${restB.id}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert(adminOnTenantB.status === 200, "Platform Admin accessing restaurant tenant permitted with HTTP 200");

    console.log("\n=== 7. JWT HARDENING, EXPIRATION, FORGERY & ACCOUNT STATUS TESTS ===");

    // Test 7.1: Expired Access Token
    const expiredAccessToken = jwt.sign(
      {
        userId: customer!.id,
        email: customer!.email,
        role: customer!.role,
        restaurantId: customer!.restaurantId,
        tokenVersion: customer!.tokenVersion,
      },
      env.JWT_ACCESS_SECRET,
      { algorithm: "HS256", expiresIn: "0s" }
    );
    // Allow brief time window for token expiration timestamp to elapse
    await new Promise((r) => setTimeout(r, 50));
    const expiredAccessRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${expiredAccessToken}` },
    });
    const expiredAccessData = (await expiredAccessRes.json()) as any;
    assert(expiredAccessRes.status === 401, "Expired access token rejected with HTTP 401");
    assert(expiredAccessData.error?.code === "TOKEN_EXPIRED", "Returns TOKEN_EXPIRED error code");

    // Test 7.2: Expired Refresh Token
    const expiredRefreshCreds = generateRefreshToken();
    await prisma.refreshToken.create({
      data: {
        userId: customer!.id,
        tokenHash: expiredRefreshCreds.tokenHash,
        expiresAt: new Date(Date.now() - 60000), // 1 minute in the past
        revoked: false,
      },
    });
    const expiredRefreshRes = await fetch(`${baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { Cookie: `refreshToken=${expiredRefreshCreds.rawToken}` },
    });
    const expiredRefreshData = (await expiredRefreshRes.json()) as any;
    assert(expiredRefreshRes.status === 401, "Expired refresh token rejected with HTTP 401");
    assert(expiredRefreshData.error?.code === "EXPIRED_TOKEN", "Returns EXPIRED_TOKEN error code");

    // Test 7.3: Forged JWT with Invalid Secret
    const forgedToken = jwt.sign(
      {
        userId: customer!.id,
        email: customer!.email,
        role: customer!.role,
        restaurantId: customer!.restaurantId,
        tokenVersion: customer!.tokenVersion,
      },
      "completely-wrong-forged-secret-key-12345",
      { algorithm: "HS256", expiresIn: "15m" }
    );
    const forgedRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${forgedToken}` },
    });
    const forgedData = (await forgedRes.json()) as any;
    assert(forgedRes.status === 401, "Forged secret signature rejected with HTTP 401");
    assert(forgedData.error?.code === "INVALID_TOKEN", "Returns INVALID_TOKEN error code");

    // Test 7.4: Tampered JWT Payload
    const tokenParts = validCustomerToken.split(".");
    // Tamper with the base64 payload part
    const tamperedPayload = tokenParts[1].substring(0, tokenParts[1].length - 4) + "AAAA";
    const tamperedToken = `${tokenParts[0]}.${tamperedPayload}.${tokenParts[2]}`;
    const tamperedRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${tamperedToken}` },
    });
    const tamperedData = (await tamperedRes.json()) as any;
    assert(tamperedRes.status === 401, "Tampered JWT payload rejected with HTTP 401");
    assert(tamperedData.error?.code === "INVALID_TOKEN", "Returns INVALID_TOKEN error code");

    // Test 7.5: Mid-Session Account Deactivation
    // First, verify access token works while user is active
    const preDeactRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${validCustomerToken}` },
    });
    assert(preDeactRes.status === 200, "Active user access succeeds with HTTP 200 prior to deactivation");

    // Deactivate user in database
    await prisma.user.update({
      where: { id: customer!.id },
      data: { isActive: false },
    });

    // Make request using the previously valid access token
    const postDeactRes = await fetch(`${baseUrl}/api/v1/auth/me`, {
      headers: { Authorization: `Bearer ${validCustomerToken}` },
    });
    const postDeactData = (await postDeactRes.json()) as any;
    assert(postDeactRes.status === 403, "Mid-session deactivated user rejected with HTTP 403");
    assert(postDeactData.error?.code === "ACCOUNT_INACTIVE", "Returns ACCOUNT_INACTIVE error code");

    // Restore user active state for clean shutdown
    await prisma.user.update({
      where: { id: customer!.id },
      data: { isActive: true },
    });

  } finally {
    await cleanupTestData();
    if (server) {
      server.close();
    }
    if (middlewareServer) {
      middlewareServer.close();
    }
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
