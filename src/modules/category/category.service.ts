import { prisma } from "../../config/database.js";
import { ConflictError, NotFoundError } from "../../utils/errors.js";
import { createAuditLog } from "../../utils/audit.js";
import type {
  CreateCategoryDto,
  UpdateCategoryDto,
  CategoryResponse,
} from "./category.types.js";

function formatCategory(category: any): CategoryResponse {
  return {
    id: category.id,
    restaurantId: category.restaurantId,
    name: category.name,
    displayOrder: category.displayOrder,
    isActive: category.isActive,
    createdAt: category.createdAt,
    updatedAt: category.updatedAt,
    ...(category._count ? { _count: category._count } : {}),
  };
}

export class CategoryService {
  async createCategory(
    restaurantId: string,
    dto: CreateCategoryDto,
    userId: string,
    ipAddress?: string
  ): Promise<CategoryResponse> {
    const created = await prisma.$transaction(async (tx) => {
      const category = await tx.category.create({
        data: {
          restaurantId,
          name: dto.name.trim(),
          displayOrder: dto.displayOrder ?? 0,
          isActive: dto.isActive ?? true,
        },
      });

      await createAuditLog({
        userId,
        action: "CATEGORY_CREATED",
        entityName: "Category",
        entityId: category.id,
        newValues: formatCategory(category),
        ipAddress,
        tx,
      });

      return category;
    });

    return formatCategory(created);
  }

  async getCategories(
    restaurantId: string,
    includeInactive = false
  ): Promise<CategoryResponse[]> {
    const categories = await prisma.category.findMany({
      where: {
        restaurantId,
        ...(includeInactive ? {} : { isActive: true }),
      },
      orderBy: { displayOrder: "asc" },
      include: {
        _count: {
          select: {
            menuItems: true,
          },
        },
      },
    });

    return categories.map(formatCategory);
  }

  async getCategoryById(
    categoryId: string,
    restaurantId: string
  ): Promise<CategoryResponse> {
    const category = await prisma.category.findUnique({
      where: {
        category_tenant_uq: {
          id: categoryId,
          restaurantId,
        },
      },
      include: {
        _count: {
          select: {
            menuItems: true,
          },
        },
      },
    });

    if (!category) {
      throw new NotFoundError(
        "Category not found in your restaurant",
        "CATEGORY_NOT_FOUND"
      );
    }

    return formatCategory(category);
  }

  async updateCategory(
    categoryId: string,
    restaurantId: string,
    dto: UpdateCategoryDto,
    userId: string,
    ipAddress?: string
  ): Promise<CategoryResponse> {
    const existing = await prisma.category.findUnique({
      where: {
        category_tenant_uq: {
          id: categoryId,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Category not found in your restaurant",
        "CATEGORY_NOT_FOUND"
      );
    }

    const updated = await prisma.$transaction(async (tx) => {
      const result = await tx.category.update({
        where: { id: categoryId },
        data: {
          ...(dto.name ? { name: dto.name.trim() } : {}),
          ...(dto.displayOrder !== undefined ? { displayOrder: dto.displayOrder } : {}),
          ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        },
      });

      await createAuditLog({
        userId,
        action: "CATEGORY_UPDATED",
        entityName: "Category",
        entityId: categoryId,
        oldValues: formatCategory(existing),
        newValues: formatCategory(result),
        ipAddress,
        tx,
      });

      return result;
    });

    return formatCategory(updated);
  }

  async deleteCategory(
    categoryId: string,
    restaurantId: string,
    userId: string,
    ipAddress?: string
  ): Promise<void> {
    const existing = await prisma.category.findUnique({
      where: {
        category_tenant_uq: {
          id: categoryId,
          restaurantId,
        },
      },
    });

    if (!existing) {
      throw new NotFoundError(
        "Category not found in your restaurant",
        "CATEGORY_NOT_FOUND"
      );
    }

    // Check if category has associated menu items
    const itemCount = await prisma.menuItem.count({
      where: {
        categoryId,
        restaurantId,
      },
    });

    if (itemCount > 0) {
      throw new ConflictError(
        "Cannot delete category because it contains active or linked menu items. Please reassign or delete the menu items, or deactivate the category.",
        "CATEGORY_NOT_EMPTY"
      );
    }

    await prisma.$transaction(async (tx) => {
      await tx.category.delete({
        where: { id: categoryId },
      });

      await createAuditLog({
        userId,
        action: "CATEGORY_DELETED",
        entityName: "Category",
        entityId: categoryId,
        oldValues: formatCategory(existing),
        ipAddress,
        tx,
      });
    });
  }
}

export const categoryService = new CategoryService();

