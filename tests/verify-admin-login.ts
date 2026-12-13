import { prisma } from "../src/config/database.js";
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

async function verifySuperAdminLogin(): Promise<void> {
  console.log("\n================================================================");
  console.log("  FOODBARI SUPER ADMIN AUTHENTICATION & RBAC VERIFICATION       ");
  console.log("================================================================\n");

  const adminEmail = process.env.ADMIN_EMAIL || "admin@foodbari.com";
  const adminPassword = process.env.ADMIN_PASSWORD || "FoodBariAdmin@2026!";
  const apiBase = "http://localhost:5000/api/v1";

  // 1. Database Record Verification
  console.log("--- 1. Database Super Admin Record Integrity ---");
  const adminRecord = await prisma.user.findUnique({
    where: { email: adminEmail },
  });

  assert(Boolean(adminRecord), `Super Admin user record exists for email "${adminEmail}"`);
  assert(adminRecord?.role === UserRole.ADMIN, "User role in database is strictly ADMIN");
  assert(adminRecord?.restaurantId === null, "User restaurantId is null (system-wide platform authority)");
  assert(adminRecord?.isActive === true, "User is_active flag is true");
  assert(
    adminRecord?.passwordHash.startsWith("$2b$12$") || adminRecord?.passwordHash.startsWith("$2a$12$"),
    "Password hash is bcrypt with 12 salt rounds"
  );

  // 2. Authentication Flow (POST /auth/login)
  console.log("\n--- 2. End-to-End Login via HTTP API ---");
  const loginRes = await fetch(`${apiBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: adminEmail,
      password: adminPassword,
    }),
  });

  assert(loginRes.status === 200, `POST /auth/login returns HTTP 200 (received ${loginRes.status})`);
  const loginJson = (await loginRes.json()) as any;
  assert(loginJson.success === true, "Login response envelope contains success: true");
  assert(loginJson.data?.user?.email === adminEmail, "Authenticated user email matches admin email");
  assert(loginJson.data?.user?.role === "ADMIN", "Authenticated role in payload is strictly ADMIN");
  assert(loginJson.data?.user?.restaurantId === null, "Admin restaurantId is null in sanitized user payload");
  assert(Boolean(loginJson.data?.accessToken), "Login successfully issued a valid JWT access token");

  const adminToken = loginJson.data?.accessToken as string;

  // 3. Incorrect Password Rejection
  console.log("\n--- 3. Invalid Password Security Check ---");
  const badLoginRes = await fetch(`${apiBase}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      identifier: adminEmail,
      password: "WrongPassword123!",
    }),
  });
  assert(badLoginRes.status === 401, "Incorrect password rejected with HTTP 401 Unauthorized");

  // 4. Admin RBAC Access to Restaurant Management
  console.log("\n--- 4. Admin Portal Access (GET /admin/restaurants) ---");
  const adminAccessRes = await fetch(`${apiBase}/admin/restaurants`, {
    method: "GET",
    headers: {
      Authorization: `Bearer ${adminToken}`,
    },
  });

  assert(
    adminAccessRes.status === 200,
    `Super Admin authorized on GET /admin/restaurants (HTTP ${adminAccessRes.status})`
  );
  const adminAccessJson = (await adminAccessRes.json()) as any;
  assert(adminAccessJson.success === true, "Admin restaurants endpoint returned success: true");
  assert(Array.isArray(adminAccessJson.data?.restaurants), "Admin can access platform restaurant list");

  // 5. Customer Role Rejection on Admin Endpoints
  console.log("\n--- 5. Customer Access Rejection on Admin Endpoints ---");
  // Log in as customer
  const customerEmail = "rupeshkatuwal53@gmail.com";
  const customerUser = await prisma.user.findUnique({
    where: { email: customerEmail },
  });

  if (customerUser) {
    // Generate customer token using token utility
    const { signAccessToken } = await import("../src/utils/token.js");
    const customerToken = signAccessToken({
      userId: customerUser.id,
      email: customerUser.email,
      role: customerUser.role,
      restaurantId: customerUser.restaurantId,
      tokenVersion: customerUser.tokenVersion,
    });

    const customerAccessRes = await fetch(`${apiBase}/admin/restaurants`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${customerToken}`,
      },
    });

    assert(
      customerAccessRes.status === 403,
      `Customer role correctly denied on /admin/restaurants with HTTP 403 Forbidden (received ${customerAccessRes.status})`
    );
  }

  // 6. Verify Customer Account Integrity
  console.log("\n--- 6. Customer Account Integrity (Zero Collateral Mutation) ---");
  const reloadedCustomer = await prisma.user.findUnique({
    where: { email: customerEmail },
  });
  assert(Boolean(reloadedCustomer), "Customer account rupeshkatuwal53@gmail.com is fully preserved");
  assert(reloadedCustomer?.role === UserRole.CUSTOMER, "Customer role was not modified or overwritten");

  console.log("\n================================================================");
  console.log(`ALL VERIFICATION CHECKS PASSED: ${passed} passed, ${failed} failed`);
  console.log("================================================================\n");
}

verifySuperAdminLogin()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("Verification failed:", err);
    process.exit(1);
  });
