import type { Request, Response, NextFunction } from "express";
import { ForbiddenError, UnauthorizedError, ValidationError } from "../../utils/errors.js";
import { createCategorySchema, updateCategorySchema } from "./category.validation.js";
import { categoryService } from "./category.service.js";

export class CategoryController {
  private getAuthenticatedRestaurantId(req: Request): string {
    if (!req.user) {
      throw new UnauthorizedError("Authentication required");
    }
    if (!req.user.restaurantId) {
      throw new ForbiddenError(
        "User is not assigned to a restaurant tenant",
        "TENANT_NOT_ASSIGNED"
      );
    }
    return req.user.restaurantId;
  }

  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const parsed = createCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid category data", parsed.error.issues);
      }

      const category = await categoryService.createCategory(
        restaurantId,
        parsed.data,
        req.user!.id,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Category created successfully",
        data: { category },
      });
    } catch (err) {
      next(err);
    }
  }

  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const includeInactive = req.query.includeInactive === "true";

      const categories = await categoryService.getCategories(restaurantId, includeInactive);

      res.status(200).json({
        success: true,
        data: { categories },
      });
    } catch (err) {
      next(err);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Category ID is required");
      }

      const category = await categoryService.getCategoryById(id, restaurantId);

      res.status(200).json({
        success: true,
        data: { category },
      });
    } catch (err) {
      next(err);
    }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Category ID is required");
      }

      const parsed = updateCategorySchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid category update data", parsed.error.issues);
      }

      const category = await categoryService.updateCategory(
        id,
        restaurantId,
        parsed.data,
        req.user!.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Category updated successfully",
        data: { category },
      });
    } catch (err) {
      next(err);
    }
  }

  async delete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Category ID is required");
      }

      await categoryService.deleteCategory(id, restaurantId, req.user!.id, req.ip);

      res.status(200).json({
        success: true,
        message: "Category deleted successfully",
      });
    } catch (err) {
      next(err);
    }
  }
}

export const categoryController = new CategoryController();

