import type { Request, Response, NextFunction } from "express";
import { ForbiddenError, UnauthorizedError, ValidationError } from "../../utils/errors.js";
import {
  createMenuItemSchema,
  updateMenuItemSchema,
  menuItemQuerySchema,
} from "./menu.validation.js";
import { menuService } from "./menu.service.js";

export class MenuController {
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
      const parsed = createMenuItemSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid menu item data", parsed.error.issues);
      }

      const menuItem = await menuService.createMenuItem(
        restaurantId,
        parsed.data,
        req.user!.id,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Menu item created successfully",
        data: { menuItem },
      });
    } catch (err) {
      next(err);
    }
  }

  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const parsed = menuItemQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError("Invalid query parameters", parsed.error.issues);
      }

      const menuItems = await menuService.getMenuItems(restaurantId, parsed.data);

      res.status(200).json({
        success: true,
        data: { menuItems },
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
        throw new ValidationError("Menu item ID is required");
      }

      const menuItem = await menuService.getMenuItemById(id, restaurantId);

      res.status(200).json({
        success: true,
        data: { menuItem },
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
        throw new ValidationError("Menu item ID is required");
      }

      const parsed = updateMenuItemSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid menu item update data", parsed.error.issues);
      }

      const menuItem = await menuService.updateMenuItem(
        id,
        restaurantId,
        parsed.data,
        req.user!.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Menu item updated successfully",
        data: { menuItem },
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
        throw new ValidationError("Menu item ID is required");
      }

      await menuService.deleteMenuItem(id, restaurantId, req.user!.id, req.ip);

      res.status(200).json({
        success: true,
        message: "Menu item deleted successfully",
      });
    } catch (err) {
      next(err);
    }
  }

  async uploadImage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Menu item ID is required");
      }
      if (!req.file) {
        throw new ValidationError("No image file provided for upload", "MISSING_FILE");
      }

      const menuItem = await menuService.uploadItemImage(
        id,
        restaurantId,
        req.file,
        req.user!.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Menu item image uploaded successfully",
        data: { menuItem },
      });
    } catch (err) {
      next(err);
    }
  }

  async removeImage(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = this.getAuthenticatedRestaurantId(req);
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Menu item ID is required");
      }

      const menuItem = await menuService.removeItemImage(
        id,
        restaurantId,
        req.user!.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Menu item image removed successfully",
        data: { menuItem },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const menuController = new MenuController();

