import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { z } from "zod";
import { prisma, disconnectDatabase } from "../config/database.js";
import { hashPassword } from "../utils/password.js";
import { UserRole } from "../generated/prisma/enums.js";
import { env } from "../config/env.js";

const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password cannot exceed 128 characters");

interface DbInfoRow {
  db_name: string;
  current_user: string;
  server_port: number | null;
}

export async function cleanupCustomerAndUpdateAdmin(): Promise<void> {
  console.log("\n================================================================");
  console.log("  FOODBARI: CUSTOMER ACCOUNT CLEANUP & ADMIN PHONE REASSIGNMENT  ");
  console.log("================================================================");

  let rl: readline.Interface | null = null;
  const getReadline = () => {
    if (!rl) {
      rl = readline.createInterface({ input, output });
    }
    return rl;
  };

  try {
    // 1. Verify Connected Database Identity
    const dbInfo = await prisma.$queryRaw<DbInfoRow[]>`
      SELECT 
        current_database() as db_name, 
        current_user as current_user, 
        inet_server_port() as server_port;
    `;

    const currentDb = dbInfo[0]?.db_name || "unknown";
    const currentUser = dbInfo[0]?.current_user || "unknown";
    const serverPort = dbInfo[0]?.server_port ?? 5434;

    console.log(`\n🔍 Target Database Verification:`);
    console.log(`   Database Name : ${currentDb}`);
    console.log(`   Connected User: ${currentUser}`);
    console.log(`   Port          : ${serverPort}`);
    console.log(`   Environment   : ${env.NODE_ENV}`);

    if (currentDb !== "foodbare_db") {
      throw new Error(`Safety violation: Connected database is "${currentDb}", expected "foodbare_db".`);
    }

    const customerEmail = "rupeshkatuwal53@gmail.com";
    const desiredPhone = "+9779804077492";
    const adminEmail = "admin@foodbari.com";

    // 2. Pre-Deletion Inspection
    console.log(`\n--- Pre-Deletion Inspection: Customer Account ---`);
    const customer = await prisma.user.findUnique({
      where: { email: customerEmail },
      include: {
        _count: {
          select: {
            parentOrders: true,
            verifiedPayments: true,
            appliedAdjustments: true,
            performedTransactions: true,
            requestedRefunds: true,
            processedRefunds: true,
            reviews: true,
            addresses: true,
            favoriteRestaurants: true,
            favoriteItems: true,
            refreshTokens: true,
            auditLogs: true,
          },
        },
      },
    });

    if (!customer) {
      console.log(`ℹ️ Customer account "${customerEmail}" does not exist in the database.`);
    } else {
      console.log(`   Found Customer User:`);
      console.log(`   - ID          : ${customer.id}`);
      console.log(`   - Email       : ${customer.email}`);
      console.log(`   - Phone       : ${customer.phone}`);
      console.log(`   - Role        : ${customer.role}`);
      console.log(`   - Is Active   : ${customer.isActive}`);
      console.log(`   - Linked Records Count:`);
      console.log(`     * Parent Orders         : ${customer._count.parentOrders}`);
      console.log(`     * Verified Payments     : ${customer._count.verifiedPayments}`);
      console.log(`     * Applied Adjustments   : ${customer._count.appliedAdjustments}`);
      console.log(`     * Performed Transactions: ${customer._count.performedTransactions}`);
      console.log(`     * Requested Refunds     : ${customer._count.requestedRefunds}`);
      console.log(`     * Processed Refunds     : ${customer._count.processedRefunds}`);
      console.log(`     * Reviews               : ${customer._count.reviews}`);
      console.log(`     * Addresses             : ${customer._count.addresses}`);
      console.log(`     * Favorite Restaurants  : ${customer._count.favoriteRestaurants}`);
      console.log(`     * Favorite Items        : ${customer._count.favoriteItems}`);
      console.log(`     * Refresh Tokens        : ${customer._count.refreshTokens}`);
      console.log(`     * Audit Logs            : ${customer._count.auditLogs}`);

      if (customer.role !== UserRole.CUSTOMER) {
        throw new Error(
          `Safety violation: Account ${customerEmail} has role ${customer.role}, expected CUSTOMER.`
        );
      }

      // Check for financial or operational records that must not be deleted
      const hasBusinessRecords =
        customer._count.parentOrders > 0 ||
        customer._count.verifiedPayments > 0 ||
        customer._count.appliedAdjustments > 0 ||
        customer._count.performedTransactions > 0 ||
        customer._count.requestedRefunds > 0 ||
        customer._count.processedRefunds > 0;

      if (hasBusinessRecords) {
        throw new Error(
          `Safety abort: Customer account has associated financial/order records that require preservation! Aborting deletion.`
        );
      }
    }

    // 3. Inspect Super Admin Account
    console.log(`\n--- Inspection: Super Admin Account ---`);
    const admin = await prisma.user.findUnique({
      where: { email: adminEmail },
    });

    if (!admin) {
      throw new Error(`Super Admin account "${adminEmail}" was not found. Please bootstrap admin first.`);
    }

    if (admin.role !== UserRole.ADMIN) {
      throw new Error(`Safety violation: Target admin account has role ${admin.role}, expected ADMIN.`);
    }

    console.log(`   Found Super Admin User:`);
    console.log(`   - ID          : ${admin.id}`);
    console.log(`   - Email       : ${admin.email}`);
    console.log(`   - Phone       : ${admin.phone}`);
    console.log(`   - Role        : ${admin.role}`);
    console.log(`   - Restaurant  : ${admin.restaurantId ?? "NULL (Platform-wide authority)"}`);
    console.log(`   - Is Active   : ${admin.isActive}`);

    // 4. Prompt for New Super Admin Password
    let newPassword = process.env.NEW_ADMIN_PASSWORD || process.env.ADMIN_PASSWORD;

    if (!newPassword) {
      console.log(`\n🔑 Super Admin Password Reset:`);
      newPassword = await getReadline().question("Enter New Super Admin Password (min 8 chars): ");
      const confirmPassword = await getReadline().question("Confirm New Super Admin Password: ");

      if (newPassword !== confirmPassword) {
        console.error("❌ Error: Passwords do not match.");
        process.exit(1);
      }
    }

    const passwordValidation = passwordSchema.safeParse(newPassword);
    if (!passwordValidation.success) {
      console.error(`❌ Validation Error: ${passwordValidation.error.issues[0]?.message}`);
      process.exit(1);
    }
    const validatedPassword = passwordValidation.data;

    // 5. Confirmation Prompt if running interactively
    const autoConfirm =
      process.argv.includes("--yes") ||
      process.argv.includes("-y") ||
      process.env.CONFIRM_UPDATE === "yes" ||
      process.env.CONFIRM_UPDATE === "true";

    if (!autoConfirm) {
      const confirmAction = await getReadline().question(
        `\n⚠️ Confirm Action: Delete customer "${customerEmail}" and reassign phone "${desiredPhone}" to admin "${adminEmail}"? (y/N): `
      );
      if (!["y", "yes"].includes(confirmAction.trim().toLowerCase())) {
        console.log("Operation aborted by user.");
        process.exit(0);
      }
    }

    // 6. Execute Transaction
    console.log(`\n⚙️ Executing transactional database update...`);
    const newPasswordHash = await hashPassword(validatedPassword);

    const result = await prisma.$transaction(async (tx) => {
      let deletedCustomerId: string | null = null;
      let deletedTokenCount = 0;

      // A. Delete customer account if it exists
      if (customer) {
        // Delete tokens first to be clean and explicit
        const tokenDeleteRes = await tx.refreshToken.deleteMany({
          where: { userId: customer.id },
        });
        deletedTokenCount = tokenDeleteRes.count;

        // Delete any addresses or favorites if they existed
        await tx.customerAddress.deleteMany({ where: { customerId: customer.id } });
        await tx.customerFavoriteRestaurant.deleteMany({ where: { customerId: customer.id } });
        await tx.customerFavoriteItem.deleteMany({ where: { customerId: customer.id } });
        await tx.review.deleteMany({ where: { customerId: customer.id } });

        // Delete user
        await tx.user.delete({
          where: { id: customer.id },
        });
        deletedCustomerId = customer.id;
      }

      // B. Update Super Admin Account
      const updatedAdmin = await tx.user.update({
        where: { id: admin.id },
        data: {
          phone: desiredPhone,
          passwordHash: newPasswordHash,
          tokenVersion: { increment: 1 },
          isActive: true,
          role: UserRole.ADMIN,
          restaurantId: null,
        },
        select: {
          id: true,
          email: true,
          phone: true,
          role: true,
          restaurantId: true,
          isActive: true,
          tokenVersion: true,
          updatedAt: true,
        },
      });

      return {
        deletedCustomerId,
        deletedTokenCount,
        updatedAdmin,
      };
    });

    console.log("\n================================================================");
    console.log("✅ TRANSACTION COMMITTED SUCCESSFULLY                           ");
    console.log("================================================================");
    console.log(`   Customer Deleted    : ${customerEmail} (ID: ${result.deletedCustomerId ?? "None"})`);
    console.log(`   Tokens Removed      : ${result.deletedTokenCount}`);
    console.log(`   Super Admin ID      : ${result.updatedAdmin.id}`);
    console.log(`   Super Admin Email   : ${result.updatedAdmin.email}`);
    console.log(`   Super Admin Phone   : ${result.updatedAdmin.phone}`);
    console.log(`   Super Admin Role    : ${result.updatedAdmin.role}`);
    console.log(`   Super Admin Active  : ${result.updatedAdmin.isActive}`);
    console.log(`   Restaurant ID       : ${result.updatedAdmin.restaurantId ?? "NULL"}`);
    console.log(`   Token Version       : ${result.updatedAdmin.tokenVersion}`);
    console.log(`   Updated At          : ${result.updatedAdmin.updatedAt.toISOString()}`);
    console.log("================================================================\n");
  } finally {
    if (rl) {
      (rl as readline.Interface).close();
    }
    await disconnectDatabase();
  }
}

// Execute if invoked directly from CLI
if (process.argv[1]?.endsWith("cleanup-customer-and-update-admin.ts")) {
  cleanupCustomerAndUpdateAdmin()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("\n❌ Fatal Error:", err.message);
      process.exit(1);
    });
}

