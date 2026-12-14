import { prisma } from "../src/config/database.js";
import { authService } from "../src/modules/auth/auth.service.js";

async function testRace() {
  const email = `tab_race_${Date.now()}@example.com`;
  const phone = `+97798${Math.floor(10000000 + Math.random() * 90000000)}`;
  const reg = await authService.registerCustomer({ email, phone, password: "Password123!" });
  const rawToken = reg.rawRefreshToken;

  console.log("Registered user:", reg.user.id);
  console.log("Simulating 2 tabs refreshing simultaneously with identical rawRefreshToken...");

  // Send two simultaneous refreshes with same token
  const [res1, res2] = await Promise.allSettled([
    authService.refresh(rawToken),
    authService.refresh(rawToken),
  ]);

  console.log("Tab 1 result:", res1.status, res1.status === "fulfilled" ? "SUCCESS" : (res1.reason as any)?.code);
  console.log("Tab 2 result:", res2.status, res2.status === "fulfilled" ? "SUCCESS" : (res2.reason as any)?.code);

  const dbUser = await prisma.user.findUnique({ where: { id: reg.user.id } });
  console.log("User tokenVersion after concurrent refresh:", dbUser?.tokenVersion);

  const activeTokens = await prisma.refreshToken.count({
    where: { userId: reg.user.id, revoked: false }
  });
  console.log("Active un-revoked tokens remaining in DB:", activeTokens);

  await prisma.refreshToken.deleteMany({ where: { userId: reg.user.id } });
  await prisma.user.delete({ where: { id: reg.user.id } });
  await prisma.$disconnect();
  process.exit(0);
}

testRace().catch(e => {
  console.error(e);
  process.exit(1);
});
