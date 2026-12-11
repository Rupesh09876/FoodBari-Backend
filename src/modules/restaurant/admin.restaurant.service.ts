import crypto from "node:crypto";
import { prisma } from "../../config/database.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { hashPassword } from "../../utils/password.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import type {
  CreateRestaurantDto,
  UpdateRestaurantDto,
  ProvisionStaffDto,
  RestaurantResponse,
  StaffResponse,
} from "./restaurant.types.js";

function formatRestaurant(restaurant: any): RestaurantResponse {
  return {
    id: restaurant.id,
    name: restaurant.name,
    slug: restaurant.slug,
    phone: restaurant.phone,
    email: restaurant.email,
    district: restaurant.district,
    addressLine: restaurant.addressLine,
    latitude: Number(restaurant.latitude),
    longitude: Number(restaurant.longitude),
    maxDeliveryRadiusKm: Number(restaurant.maxDeliveryRadiusKm),
    deliveryEnabled: restaurant.deliveryEnabled,
    deliveryCharge: Number(restaurant.deliveryCharge),
    isActive: restaurant.isActive,
    logoUrl: restaurant.logoUrl ?? null,
    logoStorageId: restaurant.logoStorageId ?? null,
    coverImageUrl: restaurant.coverImageUrl ?? null,
    coverImageStorageId: restaurant.coverImageStorageId ?? null,
    createdAt: restaurant.createdAt,
    updatedAt: restaurant.updatedAt,
    ...(restaurant._count ? { _count: restaurant._count } : {}),
  };
}

function formatStaff(user: any): StaffResponse {
  return {
    id: user.id,
    email: user.email,
    phone: user.phone,
    role: user.role,
    restaurantId: user.restaurantId,
    firstLoginMustChangePassword: user.firstLoginMustChangePassword,
    isActive: user.isActive,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

function slugify(text: string): string {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export class AdminRestaurantService {
  async createRestaurant(
    dto: CreateRestaurantDto,
    adminUserId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const rawSlug = dto.slug ? dto.slug.trim() : slugify(dto.name);
    const slug = rawSlug.toLowerCase().trim();
    const email = dto.email.toLowerCase().trim();

    // 1. Verify slug uniqueness
    const existingSlug = await prisma.restaurant.findUnique({
      where: { slug },
    });
    if (existingSlug) {
      throw new ConflictError(
        `Restaurant with slug '${slug}' already exists`,
        "RESTAURANT_SLUG_EXISTS"
      );
    }

    // 2. Verify email uniqueness
    const existingEmail = await prisma.restaurant.findUnique({
      where: { email },
    });
    if (existingEmail) {
      throw new ConflictError(
        `Restaurant with email '${email}' already exists`,
        "RESTAURANT_EMAIL_EXISTS"
      );
    }

    // 3. If password is provided, check user table uniqueness for owner account
    const hasPassword = Boolean(dto.password && dto.password.trim().length >= 8);
    const phone = dto.phone.trim();
    if (hasPassword) {
      const existingUser = await prisma.user.findFirst({
        where: {
          OR: [{ email }, { phone }],
        },
      });
      if (existingUser) {
        if (existingUser.email === email) {
          throw new ConflictError(
            `A user account with email '${email}' already exists. Please use a unique email for the restaurant owner.`,
            "EMAIL_ALREADY_EXISTS"
          );
        }
        throw new ConflictError(
          `A user account with phone '${phone}' already exists. Please use a unique phone for the restaurant owner.`,
          "PHONE_ALREADY_EXISTS"
        );
      }
    }

    // 4. Atomically create restaurant, owner account (if password provided), and audit log
    const created = await prisma.$transaction(async (tx) => {
      const restaurant = await tx.restaurant.create({
        data: {
          name: dto.name.trim(),
          slug,
          phone,
          email,
          district: dto.district.trim(),
          addressLine: dto.addressLine.trim(),
          latitude: dto.latitude,
          longitude: dto.longitude,
          maxDeliveryRadiusKm: dto.maxDeliveryRadiusKm ?? 10.0,
          deliveryEnabled: dto.deliveryEnabled ?? true,
          deliveryCharge: dto.deliveryCharge ?? 0.0,
          isActive: dto.isActive ?? true,
        },
      });

      await createAuditLog({
        userId: adminUserId,
        action: "RESTAURANT_CREATED",
        entityName: "Restaurant",
        entityId: restaurant.id,
        newValues: formatRestaurant(restaurant),
        ipAddress,
        tx,
      });

      // If password provided, provision the RESTAURANT_OWNER user account
      if (hasPassword && dto.password) {
        const passwordHash = await hashPassword(dto.password.trim());
        const ownerUser = await tx.user.create({
          data: {
            email,
            phone,
            passwordHash,
            role: UserRole.RESTAURANT_OWNER,
            restaurantId: restaurant.id,
            isActive: true,
            firstLoginMustChangePassword: false,
            tokenVersion: 0,
          },
        });

        await createAuditLog({
          userId: adminUserId,
          action: "STAFF_PROVISIONED",
          entityName: "User",
          entityId: ownerUser.id,
          newValues: formatStaff(ownerUser),
          ipAddress,
          tx,
        });
      }

      return restaurant;
    });

    return formatRestaurant(created);
  }

  async getRestaurants(query: {
    page: number;
    limit: number;
    search?: string;
    district?: string;
    isActive?: boolean;
  }): Promise<{
    restaurants: RestaurantResponse[];
    pagination: { page: number; limit: number; total: number; totalPages: number };
  }> {
    const skip = (query.page - 1) * query.limit;
    const where: any = {};

    if (typeof query.isActive === "boolean") {
      where.isActive = query.isActive;
    }

    if (query.district) {
      where.district = { contains: query.district, mode: "insensitive" };
    }

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: "insensitive" } },
        { slug: { contains: query.search, mode: "insensitive" } },
        { district: { contains: query.search, mode: "insensitive" } },
      ];
    }

    const [total, rows] = await Promise.all([
      prisma.restaurant.count({ where }),
      prisma.restaurant.findMany({
        where,
        skip,
        take: query.limit,
        orderBy: { createdAt: "desc" },
        include: {
          _count: {
            select: {
              users: true,
              categories: true,
              menuItems: true,
            },
          },
        },
      }),
    ]);

    return {
      restaurants: rows.map(formatRestaurant),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: Math.ceil(total / query.limit) || 1,
      },
    };
  }

  async getRestaurantById(id: string): Promise<RestaurantResponse> {
    const restaurant = await prisma.restaurant.findUnique({
      where: { id },
      include: {
        _count: {
          select: {
            users: true,
            categories: true,
            menuItems: true,
          },
        },
      },
    });

    if (!restaurant) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    return formatRestaurant(restaurant);
  }

  async updateRestaurant(
    id: string,
    dto: UpdateRestaurantDto,
    adminUserId: string,
    ipAddress?: string
  ): Promise<RestaurantResponse> {
    const existing = await prisma.restaurant.findUnique({
      where: { id },
    });

    if (!existing) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    // Verify email uniqueness if being updated
    if (dto.email && dto.email.toLowerCase().trim() !== existing.email.toLowerCase()) {
      const emailInUse = await prisma.restaurant.findUnique({
        where: { email: dto.email.toLowerCase().trim() },
      });
      if (emailInUse) {
        throw new ConflictError(
          `Restaurant with email '${dto.email}' already exists`,
          "RESTAURANT_EMAIL_EXISTS"
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.restaurant.update({
        where: { id },
        data: {
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.phone ? { phone: dto.phone.trim() } : {}),
          ...(dto.email ? { email: dto.email.toLowerCase().trim() } : {}),
          ...(dto.district ? { district: dto.district.trim() } : {}),
          ...(dto.addressLine ? { addressLine: dto.addressLine.trim() } : {}),
          ...(dto.latitude !== undefined ? { latitude: dto.latitude } : {}),
          ...(dto.longitude !== undefined ? { longitude: dto.longitude } : {}),
          ...(dto.maxDeliveryRadiusKm !== undefined
            ? { maxDeliveryRadiusKm: dto.maxDeliveryRadiusKm }
            : {}),
          ...(dto.deliveryEnabled !== undefined
            ? { deliveryEnabled: dto.deliveryEnabled }
            : {}),
          ...(dto.deliveryCharge !== undefined
            ? { deliveryCharge: dto.deliveryCharge }
            : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await createAuditLog({
        userId: adminUserId,
        action: "RESTAURANT_UPDATED",
        entityName: "Restaurant",
        entityId: id,
        oldValues: formatRestaurant(existing),
        newValues: formatRestaurant(result),
        ipAddress,
        tx,
      });

      return result;
    });

    return formatRestaurant(updated);
  }

  async provisionStaff(
    restaurantId: string,
    dto: ProvisionStaffDto,
    adminUserId: string,
    ipAddress?: string
  ): Promise<{ staff: StaffResponse; temporaryPassword?: string }> {
    // 1. Verify restaurant exists
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });
    if (!restaurant) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    // 2. Role validation: Must be RESTAURANT_OWNER or RESTAURANT_MANAGER
    if (
      dto.role !== UserRole.RESTAURANT_OWNER &&
      dto.role !== UserRole.RESTAURANT_MANAGER
    ) {
      throw new ValidationError("Staff role must be RESTAURANT_OWNER or RESTAURANT_MANAGER");
    }

    const email = dto.email.toLowerCase().trim();
    const phone = dto.phone.trim();

    // 3. Verify user uniqueness
    const existingUser = await prisma.user.findFirst({
      where: {
        OR: [{ email }, { phone }],
      },
    });

    if (existingUser) {
      if (existingUser.email === email) {
        throw new ConflictError(
          "An account with this email address already exists",
          "EMAIL_ALREADY_EXISTS"
        );
      }
      throw new ConflictError(
        "An account with this phone number already exists",
        "PHONE_ALREADY_EXISTS"
      );
    }

    // 4. Secure password generation
    const temporaryPassword =
      dto.password ||
      `FdB@${crypto.randomBytes(6).toString("hex")}!9`;
    const passwordHash = await hashPassword(temporaryPassword);

    // 5. Create staff user and audit log atomically
    const newStaff = await prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          phone,
          passwordHash,
          role: dto.role,
          restaurantId, // Guaranteed non-null, matching chk_users_role_restaurant constraint
          tokenVersion: 0,
          isActive: true,
          firstLoginMustChangePassword: dto.firstLoginMustChangePassword ?? true,
        },
      });

      await createAuditLog({
        userId: adminUserId,
        action: "STAFF_PROVISIONED",
        entityName: "User",
        entityId: user.id,
        newValues: formatStaff(user),
        ipAddress,
        tx,
      });

      return user;
    });

    return {
      staff: formatStaff(newStaff),
      temporaryPassword,
    };
  }

  async getRestaurantStaff(restaurantId: string): Promise<StaffResponse[]> {
    const restaurant = await prisma.restaurant.findUnique({
      where: { id: restaurantId },
    });
    if (!restaurant) {
      throw new NotFoundError("Restaurant not found", "RESTAURANT_NOT_FOUND");
    }

    const staffList = await prisma.user.findMany({
      where: {
        restaurantId,
        role: { in: [UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER] },
      },
      orderBy: { createdAt: "asc" },
    });

    return staffList.map(formatStaff);
  }
}

export const adminRestaurantService = new AdminRestaurantService();

