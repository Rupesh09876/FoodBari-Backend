import * as readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import { z } from "zod";
import { prisma, disconnectDatabase } from "../config/database.js";
import { hashPassword } from "../utils/password.js";
import { UserRole } from "../generated/prisma/enums.js";
import { env } from "../config/env.js";

const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .email("Invalid email format")
  .max(255);

const phoneSchema = z
  .string()
  .trim()
  .min(7, "Phone number must be at least 7 characters")
  .max(50, "Phone number cannot exceed 50 characters")
  .regex(/^[+0-9\s\-()]+$/, "Phone number contains invalid characters");

const passwordSchema = z
  .string()
  .min(8, "Password must be at least 8 characters long")
  .max(128, "Password cannot exceed 128 characters");

interface DbInfoRow {
  db_name: string;
  current_user: string;
  server_port: number | null;
}

export async function bootstrapSuperAdmin(): Promise<void> {
  console.log("\n================================================================");
  console.log("  FOODBARI PLATFORM: SUPER ADMIN BOOTSTRAP UTILITY              ");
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

    // Parse flags and environment variables
    const args = process.argv.slice(2);
    const autoConfirm =
      args.includes("--yes") ||
      args.includes("-y") ||
      process.env.CONFIRM_BOOTSTRAP === "yes" ||
      process.env.CONFIRM_BOOTSTRAP === "true";
    const forceReset =
      args.includes("--force-reset-password") ||
      process.env.RESET_ADMIN_PASSWORD === "yes" ||
      process.env.RESET_ADMIN_PASSWORD === "true";

    // 2. Gather Administrator Credentials
    let rawEmail = process.env.ADMIN_EMAIL;
    if (!rawEmail) {
      rawEmail = await getReadline().question("\nEnter Super Admin Email: ");
    }
    const emailParsed = emailSchema.safeParse(rawEmail);
    if (!emailParsed.success) {
      console.error(`❌ Validation Error: ${emailParsed.error.issues[0]?.message}`);
      process.exit(1);
    }
    const email = emailParsed.data;

    let rawPhone = process.env.ADMIN_PHONE;
    if (!rawPhone) {
      rawPhone = await getReadline().question("Enter Super Admin Phone (e.g. +9779804077492): ");
    }
    const phoneParsed = phoneSchema.safeParse(rawPhone);
    if (!phoneParsed.success) {
      console.error(`❌ Validation Error: ${phoneParsed.error.issues[0]?.message}`);
      process.exit(1);
    }
    const phone = phoneParsed.data;

    let rawPassword = process.env.ADMIN_PASSWORD;
    if (!rawPassword) {
      rawPassword = await getReadline().question("Enter Super Admin Password (min 8 chars): ");
    }
    const passwordParsed = passwordSchema.safeParse(rawPassword);
    if (!passwordParsed.success) {
      console.error(`❌ Validation Error: ${passwordParsed.error.issues[0]?.message}`);
      process.exit(1);
    }
    const password = passwordParsed.data;

    // 3. Idempotency & Safety Conflict Check
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { phone }],
      },
    });

    if (existingUser) {
      if (existingUser.role !== UserRole.ADMIN) {
        console.error(
          `\n❌ CONFLICT: An account with this email/phone already exists with role [${existingUser.role}].`
        );
        console.error(
          `   FoodBari security policy prohibits silently promoting customer accounts or overwriting non-admin users.`
        );
        console.error(`   Please specify a dedicated, separate administrator email.`);
        process.exit(1);
      }

      // If account IS already an ADMIN:
      if (!forceReset) {
        console.log(
          `\nℹ️  ADMIN ACCOUNT ALREADY ACTIVE: An administrator account with email "${existingUser.email}" is already registered.`
        );
        console.log(
          `   User ID: ${existingUser.id}`
        );
        console.log(
          `   Status : ${existingUser.isActive ? "ACTIVE" : "INACTIVE"}`
        );
        console.log(
          `\n   If you need to reset the administrator password, re-run with: --force-reset-password`
        );
        return;
      }

      // Explicit password reset requested
      console.log(`\n🔐 Explicit administrator password update requested for: ${existingUser.email}`);
      const confirmReset = autoConfirm
        ? "yes"
        : await getReadline().question(
            `\nAre you sure you want to update the password for existing Super Admin "${existingUser.email}"? (y/N): `
          );

      if (!["y", "yes"].includes(confirmReset.trim().toLowerCase())) {
        console.log("Operation aborted by user.");
        return;
      }

      const newPasswordHash = await hashPassword(password);
      const updatedAdmin = await prisma.user.update({
        where: { id: existingUser.id },
        data: {
          passwordHash: newPasswordHash,
          tokenVersion: { increment: 1 },
          isActive: true,
        },
        select: {
          id: true,
          email: true,
          phone: true,
          role: true,
          isActive: true,
          updatedAt: true,
        },
      });

      console.log("\n================================================================");
      console.log("✅ SUPER ADMIN PASSWORD UPDATED SUCCESSFULLY                     ");
      console.log("================================================================");
      console.log(`   User ID     : ${updatedAdmin.id}`);
      console.log(`   Email       : ${updatedAdmin.email}`);
      console.log(`   Phone       : ${updatedAdmin.phone}`);
      console.log(`   Role        : ${updatedAdmin.role}`);
      console.log(`   Active      : ${updatedAdmin.isActive}`);
      console.log(`   Updated At  : ${updatedAdmin.updatedAt.toISOString()}`);
      console.log("================================================================\n");
      return;
    }

    // 4. Confirmation Prompt
    if (!autoConfirm) {
      const confirmPrompt = await getReadline().question(
        `\nProceed with Super Admin creation for "${email}" on database "${currentDb}"? (y/N): `
      );
      if (!["y", "yes"].includes(confirmPrompt.trim().toLowerCase())) {
        console.log("Operation aborted by user.");
        return;
      }
    }

    // 5. Secure Bcrypt Hash Generation (Configured 12 Salt Rounds)
    const passwordHash = await hashPassword(password);

    // 6. Create Super Admin User
    const newAdmin = await prisma.user.create({
      data: {
        email,
        phone,
        passwordHash,
        role: UserRole.ADMIN,
        restaurantId: null,
        isActive: true,
        firstLoginMustChangePassword: false,
        tokenVersion: 0,
      },
      select: {
        id: true,
        email: true,
        phone: true,
        role: true,
        isActive: true,
        createdAt: true,
      },
    });

    console.log("\n================================================================");
    console.log("✅ SUPER ADMIN ACCOUNT INITIALIZED SUCCESSFULLY                 ");
    console.log("================================================================");
    console.log(`   User ID     : ${newAdmin.id}`);
    console.log(`   Email       : ${newAdmin.email}`);
    console.log(`   Phone       : ${newAdmin.phone}`);
    console.log(`   Role        : ${newAdmin.role}`);
    console.log(`   Active      : ${newAdmin.isActive}`);
    console.log(`   Created At  : ${newAdmin.createdAt.toISOString()}`);
    console.log("================================================================\n");
  } finally {
    if (rl) {
      (rl as readline.Interface).close();
    }
    await disconnectDatabase();
  }
}

// Execute directly if run as a CLI script
if (process.argv[1]?.includes("bootstrap-super-admin")) {
  bootstrapSuperAdmin()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error("\n❌ Super Admin bootstrap failed:", err.message);
      process.exit(1);
    });
}

