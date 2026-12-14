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

export async function verifyAdminReassignment(password: string): Promise<void> {
  console.log("\n================================================================");
  console.log("  FOODBARI ADMIN PHONE REASSIGNMENT & LOGIN VERIFICATION       ");
  console.log("================================================================\n");

  const adminEmail = "admin@foodbari.com";
  const expectedPhone = "+9779804077492";
  const customerEmail = "rupeshkatuwal53@gmail.com";
  const apiBase = "http://localhost:5000/api/v1";

  try {
    // 1. Deleted Customer Verification
    console.log("--- 1. Verification of Customer Deletion ---");
    const oldCustomer = await prisma.user.findUnique({
      where: { email: customerEmail },
    });
    assert(oldCustomer === null, `Customer account "${customerEmail}" no longer exists in database`);

    const customerTokens = await prisma.refreshToken.findMany({
      where: { userId: "352c7451-4703-436d-a974-8e865897d046" },
    });
    assert(customerTokens.length === 0, "Customer refresh tokens successfully purged");

    // 2. Super Admin Record Integrity
    console.log("\n--- 2. Super Admin Record Integrity & Phone Reassignment ---");
    const adminRecord = await prisma.user.findUnique({
      where: { email: adminEmail },
    });

    assert(Boolean(adminRecord), `Super Admin user record exists for "${adminEmail}"`);
    assert(adminRecord?.phone === expectedPhone, `Super Admin phone is updated to "${expectedPhone}"`);
    assert(adminRecord?.role === UserRole.ADMIN, "User role is strictly ADMIN");
    assert(adminRecord?.restaurantId === null, "User restaurantId is null (system-wide authority)");
    assert(adminRecord?.isActive === true, "User is_active flag is true");
    assert(
      adminRecord?.passwordHash.startsWith("$2b$12$") || adminRecord?.passwordHash.startsWith("$2a$12$"),
      "Password hash uses bcrypt with 12 salt rounds"
    );

    // 3. Admin Login via HTTP API using Email
    console.log("\n--- 3. End-to-End Admin Login via Email ---");
    const loginRes = await fetch(`${apiBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: adminEmail,
        password: password,
      }),
    });

    assert(loginRes.status === 200, `POST /auth/login returns HTTP 200 (received ${loginRes.status})`);
    const loginJson = (await loginRes.json()) as any;
    assert(loginJson.success === true, "Login response contains success: true");
    assert(loginJson.data?.user?.email === adminEmail, "Returned user email matches admin email");
    assert(loginJson.data?.user?.phone === expectedPhone, "Returned user phone matches new WhatsApp phone");
    assert(loginJson.data?.user?.role === "ADMIN", "Returned user role is strictly ADMIN");
    assert(loginJson.data?.user?.restaurantId === null, "Restaurant ID is null");
    assert(Boolean(loginJson.data?.accessToken), "Login issued valid JWT access token");

    const adminToken = loginJson.data?.accessToken as string;

    // 4. Admin Login via HTTP API using Phone Number
    console.log("\n--- 4. End-to-End Admin Login via Phone Number ---");
    const phoneLoginRes = await fetch(`${apiBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: expectedPhone,
        password: password,
      }),
    });
    assert(
      phoneLoginRes.status === 200,
      `POST /auth/login with phone returns HTTP 200 (received ${phoneLoginRes.status})`
    );

    // 5. Admin RBAC Access to /admin/restaurants
    console.log("\n--- 5. Admin Portal Access (GET /admin/restaurants) ---");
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

    // 6. Old Customer Login Rejection
    console.log("\n--- 6. Old Customer Login Rejection ---");
    const oldCustomerLoginRes = await fetch(`${apiBase}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: customerEmail,
        password: "AnyPassword123!",
      }),
    });
    assert(
      oldCustomerLoginRes.status === 401,
      `Old customer login rejected with HTTP 401 (received ${oldCustomerLoginRes.status})`
    );

    console.log("\n================================================================");
    console.log(`ALL VERIFICATION CHECKS PASSED: ${passed} passed, ${failed} failed`);
    console.log("================================================================\n");
  } finally {
    await disconnectDatabase();
  }
}

if (process.argv[1]?.endsWith("verify-admin-reassign.ts")) {
  const pwd = process.env.NEW_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;
  if (!pwd) {
    console.error("Missing NEW_ADMIN_PASSWORD or ADMIN_PASSWORD env var");
    process.exit(1);
  }
  verifyAdminReassignment(pwd)
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("Verification failed:", err);
      process.exit(1);
    });
}

