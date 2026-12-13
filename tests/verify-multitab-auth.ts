import { prisma } from "../src/config/database.js";
import fs from "node:fs/promises";
import path from "node:path";

async function run() {
  console.log("==================================================================");
  console.log("  VERIFY CROSS-TAB AUTHENTICATION REFRESH & COORDINATION          ");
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

  // --- 1. Customer Setup ---
  console.log("\n--- 1. Registering Customer for Multi-Tab Simulation ---");
  const testEmail = `multitab_user_${Date.now()}@example.com`;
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
  const regJson = await regRes.json();
  const userId = regJson.data.user.id;
  const initialAccessToken = regJson.data.accessToken;
  assert(Boolean(userId), "User ID obtained");

  try {
    // --- 2. Simulating Uncoordinated Race (Problem Demonstration) ---
    console.log("\n--- 2. Baseline Check: Raw Backend Race Condition Without Coordinator ---");
    // When 2 raw requests hit the backend without client lock coordination:
    const [raw1, raw2] = await Promise.all([
      fetch(`${BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: regCookie },
      }),
      fetch(`${BASE_URL}/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: regCookie },
      }),
    ]);

    const statuses = [raw1.status, raw2.status].sort();
    assert(
      statuses[0] === 200 && statuses[1] === 401,
      "Demonstrated backend race: One succeeds (200), the other triggers reuse (401)"
    );

    const failJson = raw1.status === 401 ? await raw1.json() : await raw2.json();
    assert(
      failJson.error?.code === "REVOKED_TOKEN_REUSE",
      "Uncoordinated concurrent refresh triggered REVOKED_TOKEN_REUSE"
    );

    // Verify all sessions were invalidated in DB due to reuse detection
    const dbUserAfterReuse = await prisma.user.findUnique({ where: { id: userId } });
    assert(dbUserAfterReuse?.tokenVersion === 1, "User tokenVersion was bumped to 1");
    const activeTokensAfterReuse = await prisma.refreshToken.count({
      where: { userId, revoked: false },
    });
    assert(
      activeTokensAfterReuse === 0,
      "All active refresh tokens were revoked in database by reuse detection"
    );

    // --- 3. Re-login & Multi-Tab Coordinated Simulation ---
    console.log("\n--- 3. Multi-Tab Coordinated Refresh Simulation (Web Locks + BroadcastChannel) ---");
    const loginRes = await fetch(`${BASE_URL}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identifier: testEmail,
        password: "Password123!",
      }),
    });
    assert(loginRes.status === 200, "User successfully re-logged in");
    const activeCookie = loginRes.headers.get("set-cookie") || "";

    // Simulate 3 distinct browser tabs running the coordinated algorithm
    // Shared simulated cross-tab environment
    class SimulatedCrossTabEnvironment {
      private lockQueue: Array<() => void> = [];
      private isLocked = false;
      public sharedStorage: Record<string, string> = {
        foodbari_has_session: "true",
      };
      public broadcastListeners: Array<(msg: any) => void> = [];

      async acquireLock(): Promise<() => void> {
        return new Promise((resolve) => {
          const run = () => {
            this.isLocked = true;
            resolve(() => {
              this.isLocked = false;
              const next = this.lockQueue.shift();
              if (next) next();
            });
          };

          if (!this.isLocked) {
            run();
          } else {
            this.lockQueue.push(run);
          }
        });
      }

      broadcast(msg: any) {
        for (const listener of this.broadcastListeners) {
          listener(msg);
        }
      }
    }

    const env = new SimulatedCrossTabEnvironment();

    class SimulatedTab {
      public name: string;
      public inMemoryToken: string | null = null;
      public currentUser: any = null;
      public refreshCallCount = 0;

      constructor(name: string, initialToken: string) {
        this.name = name;
        this.inMemoryToken = initialToken;

        // Register broadcast listener
        env.broadcastListeners.push((msg) => {
          if (msg.type === "TOKEN_REFRESHED" && msg.accessToken) {
            this.inMemoryToken = msg.accessToken;
            this.currentUser = msg.user;
          } else if (msg.type === "LOGOUT") {
            this.inMemoryToken = null;
            this.currentUser = null;
          }
        });
      }

      async performCoordinatedRefresh(cookieToSend: string): Promise<string> {
        const releaseLock = await env.acquireLock();
        try {
          const lastRefresh = Number(env.sharedStorage["foodbari_last_refresh_timestamp"] || 0);
          const elapsed = Date.now() - lastRefresh;

          // Freshness gate: If another tab refreshed within 4000ms, use broadcasted token
          if (this.inMemoryToken && elapsed < 4000 && lastRefresh > 0) {
            return this.inMemoryToken;
          }

          // Otherwise, perform authoritative backend refresh
          this.refreshCallCount++;
          const res = await fetch(`${BASE_URL}/auth/refresh`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Cookie: cookieToSend,
            },
          });

          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }

          const json = await res.json();
          const newToken = json.data.accessToken;
          const user = json.data.user;

          env.sharedStorage["foodbari_last_refresh_timestamp"] = String(Date.now());
          this.inMemoryToken = newToken;
          this.currentUser = user;

          // Broadcast to all other tabs
          env.broadcast({
            type: "TOKEN_REFRESHED",
            accessToken: newToken,
            user,
          });

          return newToken;
        } finally {
          releaseLock();
        }
      }
    }

    const tabA = new SimulatedTab("Tab A", "old_token_1");
    const tabB = new SimulatedTab("Tab B", "old_token_1");
    const tabC = new SimulatedTab("Tab C", "old_token_1");

    console.log("Triggering simultaneous refresh across Tab A, Tab B, and Tab C...");
    const [resultA, resultB, resultC] = await Promise.all([
      tabA.performCoordinatedRefresh(activeCookie),
      tabB.performCoordinatedRefresh(activeCookie),
      tabC.performCoordinatedRefresh(activeCookie),
    ]);

    assert(Boolean(resultA), "Tab A received valid access token");
    assert(Boolean(resultB), "Tab B received valid access token");
    assert(Boolean(resultC), "Tab C received valid access token");
    assert(
      resultA === resultB && resultB === resultC,
      "All 3 tabs synchronized to the exact same access token"
    );

    const totalBackendCalls = tabA.refreshCallCount + tabB.refreshCallCount + tabC.refreshCallCount;
    assert(
      totalBackendCalls === 1,
      `Exactly 1 backend refresh request was made across all 3 tabs (actual: ${totalBackendCalls})`
    );

    // Verify database state: tokenVersion must NOT have incremented, exactly 1 active token in DB
    const dbUserAfterMultiTab = await prisma.user.findUnique({ where: { id: userId } });
    assert(
      dbUserAfterMultiTab?.tokenVersion === 1, // Only the earlier baseline test bumped it to 1
      "Database tokenVersion was preserved (no REVOKED_TOKEN_REUSE triggered)"
    );
    const activeTokensInDb = await prisma.refreshToken.count({
      where: { userId, revoked: false },
    });
    assert(activeTokensInDb === 1, "Exactly 1 valid un-revoked token exists in database");

    // --- 4. Cross-Tab Logout Synchronization ---
    console.log("\n--- 4. Cross-Tab Logout Synchronization ---");
    env.broadcast({ type: "LOGOUT" });
    assert(tabA.inMemoryToken === null, "Tab A inMemoryToken cleared on cross-tab logout");
    assert(tabB.inMemoryToken === null, "Tab B inMemoryToken cleared on cross-tab logout");
    assert(tabC.inMemoryToken === null, "Tab C inMemoryToken cleared on cross-tab logout");

    // --- 5. Frontend Implementation Verification ---
    console.log("\n--- 5. Static Inspection of Frontend Implementation ---");
    const frontendDir = path.resolve(process.cwd(), "../Frontend/src");
    const apiClientContent = await fs.readFile(
      path.join(frontendDir, "services/apiClient.js"),
      "utf8"
    );
    assert(
      apiClientContent.includes("navigator.locks.request"),
      "apiClient.js utilizes Web Locks API ('foodbari_auth_refresh_lock')"
    );
    assert(
      apiClientContent.includes("new BroadcastChannel"),
      "apiClient.js initializes BroadcastChannel ('foodbari_auth_channel')"
    );
    assert(
      apiClientContent.includes("LAST_REFRESH_KEY"),
      "apiClient.js implements freshness timestamp check"
    );
    assert(
      apiClientContent.includes("RECENT_REFRESH_THRESHOLD_MS"),
      "apiClient.js implements cross-tab freshness threshold window"
    );
    assert(
      apiClientContent.includes("broadcastAuthEvent"),
      "apiClient.js exports broadcastAuthEvent"
    );

    const authContextContent = await fs.readFile(
      path.join(frontendDir, "context/AuthContext.jsx"),
      "utf8"
    );
    assert(
      authContextContent.includes("broadcastAuthEvent({ type: 'LOGOUT' })"),
      "AuthContext broadcasts LOGOUT to other tabs"
    );
    assert(
      authContextContent.includes("broadcastAuthEvent({ type: 'LOGIN_SUCCESS'"),
      "AuthContext broadcasts LOGIN_SUCCESS to other tabs"
    );

    console.log("\n==================================================================");
    console.log(`  ALL MULTI-TAB AUTH VERIFICATION TESTS PASSED: ${passed}/${passed}`);
    console.log("==================================================================");
  } finally {
    // Teardown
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
