import { prisma } from "../../config/database.js";
import { ConflictError, NotFoundError, ValidationError } from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import { uploadImage, deleteImage } from "../../utils/storage.js";
import type {
  CreateMenuItemDto,
  UpdateMenuItemDto,
  MenuItemResponse,
} from "./menu.types.js";

function formatMenuItem(item: any): MenuItemResponse {
  return {
    id: item.id,
    restaurantId: item.restaurantId,
    categoryId: item.categoryId,
    name: item.name,
    description: item.description,
    price: Number(item.price),
    isAvailable: item.isAvailable,
    imageUrl: item.imageUrl ?? null,
    imageStorageId: item.imageStorageId ?? null,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
    ...(item.category ? { category: item.category } : {}),
  };
}

export class MenuService {
  async createMenuItem(
    restaurantId: string,
    dto: CreateMenuItemDto,
    userId: string,
    ipAddress?: string
  ): Promise<MenuItemResponse> {
    // 1. Multi-Tenant Validation: Ensure target category belongs to the authenticated user's restaurant
    const category = await prisma.category.findUnique({
      where: {
        category_tenant_uq: {
          id: dto.categoryId,
          restaurantId,
        },
      },
    });

    if (!category) {
      throw new ValidationError(
        "Target category does not exist or does not belong to your restaurant tenant"
      );
    }

    // 2. Create MenuItem and Audit Log atomically
    const created = await prisma.$transaction(async (tx) => {
      const item = await tx.menuItem.create({
        data: {
          restaurantId,
          categoryId: dto.categoryId,
          name: dto.name.trim(),
          description: dto.description?.trim() || null,
          price: dto.price,
          isAvailable: dto.isAvailable ?? true,
          imageUrl: dto.imageUrl ?? null,
          imageStorageId: dto.imageStorageId ?? null,
        },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              displayOrder: true,
            },
          },
        },
      });

      await createAuditLog({
        userId,
        action: "MENU_ITEM_CREATED",
        entityName: "MenuItem",
        entityId: item.id,
        newValues: formatMenuItem(item),
        ipAddress,
        tx,
      });

      return item;
    });

    return formatMenuItem(created);
  }

  async getMenuItems(
    restaurantId: string,
    query: { categoryId?: string; isAvailable?: boolean; search?: string }
  ): Promise<MenuItemResponse[]> {
    const where: any = {
      restaurantId,
    };

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (typeof query.isAvailable === "boolean") {
      where.isAvailable = query.isAvailable;
    }

    if (query.search) {
      where.name = { contains: query.search, mode: "insensitive" };
    }

    const items = await prisma.menuItem.findMany({
      where,
      orderBy: { name: "asc" },
      include: {
        category: {
          select: {
            id: true,
            name: true,
            displayOrder: true,
          },
        },
      },
    });

    return items.map(formatMenuItem);
  }

  async getMenuItemById(id: string, restaurantId: string): Promise<MenuItemResponse> {
    const item = await prisma.menuItem.findUnique({
      where: {
        menu_item_tenant_uq: {
          id,
          restaurantId,
        },
      },
      include: {
        category: {
          select: {
            id: true,
            name: true,
            displayOrder: true,
          },
        },
      },
    });

    if (!item) {
      throw new NotFoundError(
        "Menu item not found in your restaurant",
        "MENU_ITEM_NOT_FOUND"
      );
    }

    return formatMenuItem(item);
  }

  async updateMenuItem(
    id: string,
    restaurantId: string,
    dto: UpdateMenuItemDto,
    userId: string,
    ipAddress?: string
  ): Promise<MenuItemResponse> {
    const existing = await prisma.menuItem.findUnique({
      where: {
        menu_item_tenant_uq: {
          id,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Menu item not found in your restaurant",
        "MENU_ITEM_NOT_FOUND"
      );
    }

    // If changing category, enforce that new category belongs to the same restaurant
    if (dto.categoryId && dto.categoryId !== existing.categoryId) {
      const category = await prisma.category.findUnique({
        where: {
          category_tenant_uq: {
            id: dto.categoryId,
            restaurantId,
          },
        },
      });

      if (!category) {
        throw new ValidationError(
          "Target category does not exist or does not belong to your restaurant tenant"
        );
      }
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.menuItem.update({
        where: { id },
        data: {
          ...(dto.categoryId ? { categoryId: dto.categoryId } : {}),
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() || null }
            : {}),
          ...(dto.price !== undefined ? { price: dto.price } : {}),
          ...(dto.isAvailable !== undefined ? { isAvailable: dto.isAvailable } : {}),
          ...(dto.imageUrl !== undefined ? { imageUrl: dto.imageUrl } : {}),
          ...(dto.imageStorageId !== undefined ? { imageStorageId: dto.imageStorageId } : {}),
        },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              displayOrder: true,
            },
          },
        },
      });

      await createAuditLog({
        userId,
        action: "MENU_ITEM_UPDATED",
        entityName: "MenuItem",
        entityId: id,
        oldValues: formatMenuItem(existing),
        newValues: formatMenuItem(result),
        ipAddress,
        tx,
      });

      return result;
    });

    if (dto.imageUrl === null && existing.imageStorageId) {
      await deleteImage(existing.imageStorageId);
    }

    return formatMenuItem(updated);
  }

  /**
   * Uploads and replaces image for a menu item.
   */
  async uploadItemImage(
    id: string,
    restaurantId: string,
    file: Express.Multer.File,
    userId: string,
    ipAddress?: string
  ): Promise<MenuItemResponse> {
    const existing = await prisma.menuItem.findUnique({
      where: {
        menu_item_tenant_uq: {
          id,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Menu item not found in your restaurant",
        "MENU_ITEM_NOT_FOUND"
      );
    }

    const uploadResult = await uploadImage(file, "menu-items");

    try {
      const updated = await prisma.$transaction(async (tx) => {
        const result = await tx.menuItem.update({
          where: { id },
          data: {
            imageUrl: uploadResult.url,
            imageStorageId: uploadResult.storageId,
          },
          include: {
            category: {
              select: {
                id: true,
                name: true,
                displayOrder: true,
              },
            },
          },
        });

        await createAuditLog({
          userId,
          action: "MENU_ITEM_IMAGE_UPDATED",
          entityName: "MenuItem",
          entityId: id,
          oldValues: { imageUrl: existing.imageUrl, imageStorageId: existing.imageStorageId },
          newValues: { imageUrl: uploadResult.url, imageStorageId: uploadResult.storageId },
          ipAddress,
          tx,
        });

        return result;
      });

      if (existing.imageStorageId && existing.imageStorageId !== uploadResult.storageId) {
        await deleteImage(existing.imageStorageId);
      }

      return formatMenuItem(updated);
    } catch (err) {
      await deleteImage(uploadResult.storageId);
      throw err;
    }
  }

  /**
   * Removes image from a menu item.
   */
  async removeItemImage(
    id: string,
    restaurantId: string,
    userId: string,
    ipAddress?: string
  ): Promise<MenuItemResponse> {
    const existing = await prisma.menuItem.findUnique({
      where: {
        menu_item_tenant_uq: {
          id,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Menu item not found in your restaurant",
        "MENU_ITEM_NOT_FOUND"
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.menuItem.update({
        where: { id },
        data: {
          imageUrl: null,
          imageStorageId: null,
        },
        include: {
          category: {
            select: {
              id: true,
              name: true,
              displayOrder: true,
            },
          },
        },
      });

      await createAuditLog({
        userId,
        action: "MENU_ITEM_IMAGE_REMOVED",
        entityName: "MenuItem",
        entityId: id,
        oldValues: { imageUrl: existing.imageUrl, imageStorageId: existing.imageStorageId },
        newValues: { imageUrl: null, imageStorageId: null },
        ipAddress,
        tx,
      });

      return result;
    });

    if (existing.imageStorageId) {
      await deleteImage(existing.imageStorageId);
    }

    return formatMenuItem(updated);
  }

  async deleteMenuItem(
    id: string,
    restaurantId: string,
    userId: string,
    ipAddress?: string
  ): Promise<void> {
    const existing = await prisma.menuItem.findUnique({
      where: {
        menu_item_tenant_uq: {
          id,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Menu item not found in your restaurant",
        "MENU_ITEM_NOT_FOUND"
      );
    }

    // Preservation of historical order item snapshots: Check if item is referenced in customer orders
    const orderItemCount = await prisma.orderItem.count({
      where: { menuItemId: id },
    });

    if (orderItemCount > 0) {
      throw new ConflictError(
        "Cannot delete menu item because it is referenced in historical customer orders. Please mark it as unavailable instead.",
        "MENU_ITEM_HAS_HISTORICAL_ORDERS"
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.menuItem.delete({
        where: { id },
      });

      await createAuditLog({
        userId,
        action: "MENU_ITEM_DELETED",
        entityName: "MenuItem",
        entityId: id,
        oldValues: formatMenuItem(existing),
        ipAddress,
        tx,
      });
    });

    if (existing.imageStorageId) {
      await deleteImage(existing.imageStorageId);
    }
  }
}

export const menuService = new MenuService();

