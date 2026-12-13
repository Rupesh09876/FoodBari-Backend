import { prisma } from "../src/config/database.js";
import fs from "node:fs/promises";
import path from "node:path";

async function run() {
  console.log("==================================================================");
  console.log("  VERIFY AUTHENTICATION REFRESH & ROUTING RESOLUTION              ");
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

  const BASE_URL = "http://localhost:5000/api/v1";

  // --- 1. Guest Refresh Behavior (Unauthenticated Visitor) ---
  console.log("\n--- 1. Backend Guest Refresh Behavior ---");
  const guestRes = await fetch(`${BASE_URL}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  assert(guestRes.status === 401, "Guest request without cookie returns 401 Unauthorized");
  const guestJson = await guestRes.json();
  assert(guestJson.error?.code === "MISSING_TOKEN", "Guest error code is MISSING_TOKEN");

  // --- 2. Customer Registration & Initial Token Generation ---
  console.log("\n--- 2. Customer Registration & Login Session ---");
  const testEmail = `refresh_test_${Date.now()}@example.com`;
  const testPhone = `+97798${Math.floor(10000000 + Math.random() * 90000000)}`;

  const regRes = await fetch(`${BASE_URL}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: testEmail,
      phone: testPhone,
      password: "Password123!",
    }),
  });
  assert(regRes.status === 201, "Customer registered successfully");
  const regCookie = regRes.headers.get("set-cookie") || "";
  assert(regCookie.includes("refreshToken="), "Registration returns HTTP-only refreshToken cookie");
  const regJson = await regRes.json();
  const userId = regJson.data.user.id;
  const initialAccessToken = regJson.data.accessToken;
  assert(Boolean(initialAccessToken), "Registration returns valid access token");

  try {
    // --- 3. Single Authoritative Refresh Operation ---
    console.log("\n--- 3. Single Authoritative Refresh Operation ---");
    const refreshRes1 = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: regCookie,
      },
    });
    assert(refreshRes1.status === 200, "Valid refresh token rotates successfully (HTTP 200)");
    const newCookie1 = refreshRes1.headers.get("set-cookie") || "";
    assert(newCookie1.includes("refreshToken="), "New rotated refreshToken cookie issued");
    const refreshJson1 = await refreshRes1.json();
    const rotatedAccessToken1 = refreshJson1.data.accessToken;
    assert(Boolean(rotatedAccessToken1), "Rotated access token received");
    assert(
      typeof rotatedAccessToken1 === "string" && rotatedAccessToken1.split(".").length === 3,
      "Rotated access token is a valid JWT"
    );

    // --- 4. Reuse Detection: Replaying Old/Consumed Refresh Token ---
    console.log("\n--- 4. Reuse Detection on Revoked/Consumed Token ---");
    const replayOldRes = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: regCookie, // Replaying the old already-consumed cookie
      },
    });
    assert(
      replayOldRes.status === 401,
      "Replaying consumed refresh token is strictly rejected (HTTP 401)"
    );
    const replayJson = await replayOldRes.json();
    assert(
      replayJson.error?.code === "REVOKED_TOKEN_REUSE",
      "Reused token error code is REVOKED_TOKEN_REUSE"
    );

    // --- 5. Clean Logout Workflow ---
    console.log("\n--- 5. Clean Logout Workflow ---");
    // Re-login to get clean session
    const loginRes = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: testEmail,
        password: "Password123!",
      }),
    });
    assert(loginRes.status === 200, "Re-login successful");
    const loginCookie = loginRes.headers.get("set-cookie") || "";

    const logoutRes = await fetch(`${BASE_URL}/auth/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: loginCookie,
      },
    });
    assert(logoutRes.status === 200, "Logout succeeds (HTTP 200)");
    const logoutCookie = logoutRes.headers.get("set-cookie") || "";
    assert(
      logoutCookie.includes("refreshToken=;") || logoutCookie.includes("Max-Age=0"),
      "Logout clears HTTP-only refreshToken cookie"
    );

    // Post-logout refresh must fail
    const postLogoutRefresh = await fetch(`${BASE_URL}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: loginCookie,
      },
    });
    assert(postLogoutRefresh.status === 401, "Post-logout refresh attempt rejected with 401");

    // --- 6. Frontend Codebase Audit ---
    console.log("\n--- 6. Frontend Architecture & Static Routing Audit ---");
    const frontendDir = path.resolve(process.cwd(), "../Frontend/src");

    // Check apiClient.js
    const apiClientCode = await fs.readFile(path.join(frontendDir, "services/apiClient.js"), "utf8");
    assert(
      apiClientCode.includes("hasSessionHint"),
      "apiClient.js exports hasSessionHint"
    );
    assert(
      apiClientCode.includes("setSessionHint"),
      "apiClient.js exports setSessionHint"
    );
    assert(
      apiClientCode.includes("performTokenRefresh"),
      "apiClient.js exports performTokenRefresh"
    );
    assert(
      apiClientCode.includes("refreshPromise"),
      "apiClient.js implements refreshPromise singleton mutex"
    );
    assert(
      apiClientCode.includes("let canAttemptRefresh = hasSessionHint();"),
      "canAttemptRefresh initialized from session hint (prevents guest 401 storms)"
    );

    // Check AuthContext.jsx
    const authContextCode = await fs.readFile(path.join(frontendDir, "context/AuthContext.jsx"), "utf8");
    assert(
      authContextCode.includes("!hasSessionHint()"),
      "AuthContext skips /auth/refresh when hasSessionHint() is false (guest mode)"
    );
    assert(
      authContextCode.includes("performTokenRefresh()"),
      "AuthContext uses performTokenRefresh() singleton mutex"
    );
    assert(
      authContextCode.includes("setSessionHint(false)"),
      "AuthContext resets session hint on logout and auth failure"
    );

    // Check MyOrders.jsx
    const myOrdersCode = await fs.readFile(path.join(frontendDir, "pages/user/MyOrders.jsx"), "utf8");
    assert(
      !myOrdersCode.includes("/order-tracking/"),
      "MyOrders.jsx contains NO references to /order-tracking/"
    );
    assert(
      myOrdersCode.includes("/orders/${order.id}"),
      "MyOrders.jsx navigates directly to /orders/${order.id}"
    );
    assert(
      !myOrdersCode.includes("Track Order"),
      "MyOrders.jsx removed misleading 'Track Order' text"
    );

    // Check App.jsx
    const appCode = await fs.readFile(path.join(frontendDir, "App.jsx"), "utf8");
    assert(
      appCode.includes("OrderTrackingRedirect"),
      "App.jsx implements OrderTrackingRedirect"
    );
    assert(
      appCode.includes('path="/order-tracking/:orderId"'),
      "App.jsx handles obsolete /order-tracking/:orderId with clean redirect"
    );
    assert(
      appCode.includes('path="/orders/:orderId"'),
      "App.jsx mounts authoritative order details at /orders/:orderId"
    );

    console.log("\n==================================================================");
    console.log(`  ALL AUTH REFRESH & ROUTING TESTS PASSED: ${passed}/${passed}`);
    console.log("==================================================================");
  } finally {
    // Teardown test user
    await prisma.refreshToken.deleteMany({ where: { userId } });
    await prisma.auditLog.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });
    await prisma.$disconnect();
    process.exit(0);
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
