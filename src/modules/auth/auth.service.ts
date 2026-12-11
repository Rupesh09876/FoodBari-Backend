import { prisma } from "../../config/database.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { hashPassword, comparePassword, dummyPasswordCheck } from "../../utils/password.js";
import {
  signAccessToken,
  generateRefreshToken,
  hashRefreshToken,
} from "../../utils/token.js";
import {
  ConflictError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
} from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import { uploadImage, deleteImage } from "../../utils/storage.js";
import type {
  RegisterCustomerDto,
  LoginDto,
  AuthSessionResult,
  AuthUserResponse,
  UpdateProfileDto,
} from "./auth.types.js";

/**
 * Sanitizes a Prisma User entity by removing sensitive fields like passwordHash.
 */
function sanitizeUser(user: {
  id: string;
  email: string;
  phone: string;
  name?: string | null;
  role: UserRole;
  restaurantId: string | null;
  avatarUrl?: string | null;
  firstLoginMustChangePassword: boolean;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  restaurant?: {
    id: string;
    name: string;
    slug: string;
    isActive: boolean;
  } | null;
}): AuthUserResponse {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    name: user.name || null,
    role: user.role,
    restaurantId: user.restaurantId,
    avatarUrl: user.avatarUrl || null,
    firstLoginMustChangePassword: user.firstLoginMustChangePassword,
    isActive: user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    restaurant: user.restaurant || null,
  };
}

function getIdentifierCandidates(rawIdentifier: string): {
  emailCandidate: string | null;
  phoneCandidates: string[];
} {
  const trimmed = rawIdentifier.trim();
  const isEmail = trimmed.includes("@");
  if (isEmail) {
    return {
      emailCandidate: trimmed.toLowerCase(),
      phoneCandidates: [],
    };
  }

  const phoneCandidates = new Set<string>();
  phoneCandidates.add(trimmed);

  const cleanDigits = trimmed.replace(/[^\d+]/g, "");
  if (cleanDigits) {
    phoneCandidates.add(cleanDigits);

    if (/^\d{10}$/.test(cleanDigits)) {
      phoneCandidates.add(`+977${cleanDigits}`);
      phoneCandidates.add(`0${cleanDigits}`);
    } else if (/^\+977\d{10}$/.test(cleanDigits)) {
      const localPart = cleanDigits.slice(4);
      phoneCandidates.add(localPart);
      phoneCandidates.add(`0${localPart}`);
      phoneCandidates.add(`977${localPart}`);
    } else if (/^977\d{10}$/.test(cleanDigits)) {
      const localPart = cleanDigits.slice(3);
      phoneCandidates.add(`+${cleanDigits}`);
      phoneCandidates.add(localPart);
      phoneCandidates.add(`0${localPart}`);
    } else if (/^0\d{10}$/.test(cleanDigits)) {
      const localPart = cleanDigits.slice(1);
      phoneCandidates.add(localPart);
      phoneCandidates.add(`+977${localPart}`);
    }
  }

  return {
    emailCandidate: null,
    phoneCandidates: Array.from(phoneCandidates),
  };
}

export class AuthService {
  /**
   * Public customer registration.
   * Strictly enforces CUSTOMER role and null restaurantId.
   */
  async registerCustomer(dto: RegisterCustomerDto): Promise<AuthSessionResult> {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const normalizedPhone = dto.phone.trim();

    // 1. Verify email uniqueness
    const existingEmail = await prisma.user.findUnique({
      where: { email: normalizedEmail },
    });
    if (existingEmail) {
      throw new ConflictError(
        "An account with this email address already exists",
        "EMAIL_ALREADY_EXISTS"
      );
    }

    // 2. Verify phone uniqueness
    const existingPhone = await prisma.user.findFirst({
      where: { phone: normalizedPhone },
    });
    if (existingPhone) {
      throw new ConflictError(
        "An account with this phone number already exists",
        "PHONE_ALREADY_EXISTS"
      );
    }

    // 3. Hash password using bcrypt (12 rounds)
    const passwordHash = await hashPassword(dto.password);

    // 4. Generate refresh token credentials
    const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

    // 5. Create user and initial refresh token atomically
    const newUser = await prisma.$transaction(async (tx) => {
      const createdUser = await tx.user.create({
        data: {
          email: normalizedEmail,
          phone: normalizedPhone,
          passwordHash,
          role: UserRole.CUSTOMER, // Invariant: public registration is strictly CUSTOMER
          restaurantId: null, // Invariant: customers cannot be tied to restaurants
          tokenVersion: 0,
          isActive: true,
          firstLoginMustChangePassword: false,
        },
      });

      await tx.refreshToken.create({
        data: {
          userId: createdUser.id,
          tokenHash,
          expiresAt,
          revoked: false,
        },
      });

      return createdUser;
    });

    // 6. Sign access token
    const accessToken = signAccessToken({
      userId: newUser.id,
      email: newUser.email,
      role: newUser.role,
      restaurantId: newUser.restaurantId,
      tokenVersion: newUser.tokenVersion,
    });

    return {
      user: sanitizeUser(newUser),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  /**
   * User login supporting email or phone identifiers.
   */
  async login(dto: LoginDto): Promise<AuthSessionResult> {
    const { emailCandidate, phoneCandidates } = getIdentifierCandidates(dto.identifier);

    const orConditions: Array<{ email?: string; phone?: { in: string[] } | string }> = [];
    if (emailCandidate) {
      orConditions.push({ email: emailCandidate });
    }
    if (phoneCandidates.length > 0) {
      orConditions.push({ phone: { in: phoneCandidates } });
    }

    // 1. Find user by email or phone
    const user = await prisma.user.findFirst({
      where: {
        OR: orConditions,
      },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    });

    // 2. Anti-enumeration / timing-attack mitigation if user does not exist
    if (!user) {
      await dummyPasswordCheck(dto.password);
      throw new UnauthorizedError(
        "Invalid credentials. Please verify your email/phone and password.",
        "INVALID_CREDENTIALS"
      );
    }

    // 3. Verify password
    const isPasswordValid = await comparePassword(dto.password, user.passwordHash);
    if (!isPasswordValid) {
      throw new UnauthorizedError(
        "Invalid credentials. Please verify your email/phone and password.",
        "INVALID_CREDENTIALS"
      );
    }

    // 4. Verify account active status
    if (!user.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    // 5. Generate and store refresh token
    const { rawToken, tokenHash, expiresAt } = generateRefreshToken();

    await prisma.refreshToken.create({
      data: {
        userId: user.id,
        tokenHash,
        expiresAt,
        revoked: false,
      },
    });

    // 6. Sign short-lived access token
    const accessToken = signAccessToken({
      userId: user.id,
      email: user.email,
      role: user.role,
      restaurantId: user.restaurantId,
      tokenVersion: user.tokenVersion,
    });

    return {
      user: sanitizeUser(user),
      accessToken,
      rawRefreshToken: rawToken,
    };
  }

  /**
   * Refreshes access token with full refresh-token rotation and reuse detection.
   */
  async refresh(rawRefreshToken: string): Promise<AuthSessionResult> {
    if (!rawRefreshToken || typeof rawRefreshToken !== "string") {
      throw new UnauthorizedError("Refresh token is required", "MISSING_TOKEN");
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);

    const tokenRecord = await prisma.refreshToken.findUnique({
      where: { tokenHash },
      include: {
        user: {
          include: {
            restaurant: {
              select: {
                id: true,
                name: true,
                slug: true,
                isActive: true,
              },
            },
          },
        },
      },
    });

    if (!tokenRecord) {
      throw new UnauthorizedError("Invalid refresh token", "INVALID_TOKEN");
    }

    // 1. REUSE DETECTION: If a previously revoked refresh token is presented,
    // it signals that a compromised token was replayed. Immediately revoke all
    // refresh tokens for that user and increment token_version.
    if (tokenRecord.revoked) {
      await prisma.$transaction([
        prisma.refreshToken.updateMany({
          where: { userId: tokenRecord.userId },
          data: { revoked: true },
        }),
        prisma.user.update({
          where: { id: tokenRecord.userId },
          data: { tokenVersion: { increment: 1 } },
        }),
      ]);

      throw new UnauthorizedError(
        "Compromised session detected. All user sessions have been terminated. Please log in again.",
        "REVOKED_TOKEN_REUSE"
      );
    }

    // 2. Check token expiration
    if (tokenRecord.expiresAt < new Date()) {
      throw new UnauthorizedError(
        "Refresh token has expired. Please log in again.",
        "EXPIRED_TOKEN"
      );
    }

    // 3. Check user active status
    if (!tokenRecord.user.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    // 4. Token Rotation: Atomically consume old token and issue replacement
    const nextRefreshToken = generateRefreshToken();

    // Perform atomic conditional rotation inside an interactive transaction
    const rotationResult = await prisma.$transaction(async (tx) => {
      // Conditionally consume the old token ONLY if it is still un-revoked
      const updateResult = await tx.refreshToken.updateMany({
        where: {
          id: tokenRecord.id,
          revoked: false,
        },
        data: {
          revoked: true,
        },
      });

      if (updateResult.count === 0) {
        // Concurrent reuse detected: another simultaneous request consumed this token first.
        // Immediately revoke all refresh tokens for this user and increment tokenVersion.
        await tx.refreshToken.updateMany({
          where: { userId: tokenRecord.userId },
          data: { revoked: true },
        });
        await tx.user.update({
          where: { id: tokenRecord.userId },
          data: { tokenVersion: { increment: 1 } },
        });

        // Critical: return indicator so the transaction commits rather than rolling back
        return { success: false, reused: true } as const;
      }

      // Successfully consumed original token: issue replacement in the same transaction
      await tx.refreshToken.create({
        data: {
          userId: tokenRecord.userId,
          tokenHash: nextRefreshToken.tokenHash,
          expiresAt: nextRefreshToken.expiresAt,
          revoked: false,
        },
      });

      return { success: true, reused: false } as const;
    });

    // Throw reuse error AFTER the transaction has committed all session revocations
    if (rotationResult.reused) {
      throw new UnauthorizedError(
        "Compromised session detected. All user sessions have been terminated. Please log in again.",
        "REVOKED_TOKEN_REUSE"
      );
    }

    const accessToken = signAccessToken({
      userId: tokenRecord.user.id,
      email: tokenRecord.user.email,
      role: tokenRecord.user.role,
      restaurantId: tokenRecord.user.restaurantId,
      tokenVersion: tokenRecord.user.tokenVersion,
    });

    return {
      user: sanitizeUser(tokenRecord.user),
      accessToken,
      rawRefreshToken: nextRefreshToken.rawToken,
    };
  }

  /**
   * Revokes the current refresh token on user logout.
   */
  async logout(rawRefreshToken?: string): Promise<void> {
    if (!rawRefreshToken || typeof rawRefreshToken !== "string") {
      return;
    }

    const tokenHash = hashRefreshToken(rawRefreshToken);
    await prisma.refreshToken.updateMany({
      where: { tokenHash, revoked: false },
      data: { revoked: true },
    });
  }

  /**
   * Secure password change workflow (including first-login forced reset).
   */
  async changePassword(
    userId: string,
    dto: { currentPassword: string; newPassword: string },
    ipAddress?: string
  ): Promise<AuthSessionResult> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    if (!user.isActive) {
      throw new ForbiddenError("Account is inactive", "ACCOUNT_INACTIVE");
    }

    const isMatch = await comparePassword(dto.currentPassword, user.passwordHash);
    if (!isMatch) {
      throw new UnauthorizedError("Current password is incorrect", "INVALID_CREDENTIALS");
    }

    const newPasswordHash = await hashPassword(dto.newPassword);
    const nextRefreshToken = generateRefreshToken();

    const updatedUser = await prisma.$transaction(async (tx) => {
      // Revoke all existing sessions
      await tx.refreshToken.updateMany({
        where: { userId },
        data: { revoked: true },
      });

      // Update password, clear firstLoginMustChangePassword, increment tokenVersion
      const updated = await tx.user.update({
        where: { id: userId },
        data: {
          passwordHash: newPasswordHash,
          firstLoginMustChangePassword: false,
          tokenVersion: { increment: 1 },
        },
      });

      // Create new session refresh token
      await tx.refreshToken.create({
        data: {
          userId,
          tokenHash: nextRefreshToken.tokenHash,
          expiresAt: nextRefreshToken.expiresAt,
          revoked: false,
        },
      });

      // Immutable audit log recording password change
      await createAuditLog({
        userId,
        action: "PASSWORD_CHANGED",
        entityName: "User",
        entityId: userId,
        ipAddress,
        tx,
      });

      return updated;
    });

    const accessToken = signAccessToken({
      userId: updatedUser.id,
      email: updatedUser.email,
      role: updatedUser.role,
      restaurantId: updatedUser.restaurantId,
      tokenVersion: updatedUser.tokenVersion,
    });

    return {
      user: sanitizeUser(updatedUser),
      accessToken,
      rawRefreshToken: nextRefreshToken.rawToken,
    };
  }

  /**
   * Retrieves authenticated user details by user ID.
   */
  async getMe(userId: string): Promise<AuthUserResponse> {
    const user = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    });

    if (!user) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    if (!user.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    return sanitizeUser(user);
  }

  /**
   * Updates authenticated user profile details (name, phone).
   */
  async updateProfile(
    userId: string,
    dto: UpdateProfileDto,
    ipAddress?: string
  ): Promise<AuthUserResponse> {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    if (!existing.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    const data: { name?: string; phone?: string } = {};

    if (dto.name !== undefined) {
      data.name = dto.name.trim();
    }

    if (dto.phone !== undefined) {
      const normalizedPhone = dto.phone.trim();
      if (normalizedPhone !== existing.phone) {
        const phoneCandidate = await prisma.user.findFirst({
          where: {
            phone: normalizedPhone,
            NOT: { id: userId },
          },
        });
        if (phoneCandidate) {
          throw new ConflictError(
            "An account with this phone number already exists",
            "PHONE_ALREADY_EXISTS"
          );
        }
        data.phone = normalizedPhone;
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.user.update({
        where: { id: userId },
        data,
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              slug: true,
              isActive: true,
            },
          },
        },
      });

      await createAuditLog({
        userId,
        action: "USER_PROFILE_UPDATED",
        entityName: "User",
        entityId: userId,
        oldValues: { name: existing.name, phone: existing.phone },
        newValues: data,
        ipAddress,
        tx,
      });

      return res;
    });

    return sanitizeUser(updated);
  }

  /**
   * Uploads and replaces user profile avatar image.
   */
  async updateAvatar(
    userId: string,
    file: Express.Multer.File,
    ipAddress?: string
  ): Promise<AuthUserResponse> {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    if (!existing.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    const uploadResult = await uploadImage(file, "avatars");

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const res = await tx.user.update({
          where: { id: userId },
          data: {
            avatarUrl: uploadResult.url,
            avatarStorageId: uploadResult.storageId,
          },
          include: {
            restaurant: {
              select: {
                id: true,
                name: true,
                slug: true,
                isActive: true,
              },
            },
          },
        });

        await createAuditLog({
          userId,
          action: "USER_AVATAR_UPDATED",
          entityName: "User",
          entityId: userId,
          oldValues: { avatarUrl: existing.avatarUrl, avatarStorageId: existing.avatarStorageId },
          newValues: { avatarUrl: uploadResult.url, avatarStorageId: uploadResult.storageId },
          ipAddress,
          tx,
        });

        return res;
      });

      if (existing.avatarStorageId && existing.avatarStorageId !== uploadResult.storageId) {
        await deleteImage(existing.avatarStorageId);
      }

      return sanitizeUser(updated);
    } catch (err) {
      await deleteImage(uploadResult.storageId);
      throw err;
    }
  }

  /**
   * Removes user profile avatar image.
   */
  async removeAvatar(userId: string, ipAddress?: string): Promise<AuthUserResponse> {
    const existing = await prisma.user.findUnique({
      where: { id: userId },
      include: {
        restaurant: {
          select: {
            id: true,
            name: true,
            slug: true,
            isActive: true,
          },
        },
      },
    });

    if (!existing) {
      throw new NotFoundError("User not found", "USER_NOT_FOUND");
    }

    if (!existing.isActive) {
      throw new ForbiddenError(
        "Account is inactive. Please contact system support.",
        "ACCOUNT_INACTIVE"
      );
    }

    if (existing.avatarStorageId) {
      await deleteImage(existing.avatarStorageId);
    }

    const updated = await prisma.$transaction(async (tx) => {
      const res = await tx.user.update({
        where: { id: userId },
        data: {
          avatarUrl: null,
          avatarStorageId: null,
        },
        include: {
          restaurant: {
            select: {
              id: true,
              name: true,
              slug: true,
              isActive: true,
            },
          },
        },
      });

      await createAuditLog({
        userId,
        action: "USER_AVATAR_REMOVED",
        entityName: "User",
        entityId: userId,
        oldValues: { avatarUrl: existing.avatarUrl, avatarStorageId: existing.avatarStorageId },
        newValues: { avatarUrl: null, avatarStorageId: null },
        ipAddress,
        tx,
      });

      return res;
    });

    return sanitizeUser(updated);
  }
}

export const authService = new AuthService();

