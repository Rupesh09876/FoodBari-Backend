import type { Request, Response, NextFunction } from "express";
import { ValidationError } from "../../utils/errors.js";
import { restaurantQuerySchema } from "./restaurant.validation.js";
import { publicRestaurantService } from "./public.restaurant.service.js";

export class PublicRestaurantController {
  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = restaurantQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError("Invalid query parameters", parsed.error.issues);
      }

      const result = await publicRestaurantService.getPublicRestaurants(parsed.data);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  async getBySlug(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
      if (!slug) {
        throw new ValidationError("Restaurant slug is required");
      }

      const restaurant = await publicRestaurantService.getPublicRestaurantBySlug(slug);

      res.status(200).json({
        success: true,
        data: { restaurant },
      });
    } catch (err) {
      next(err);
    }
  }

  async getCategories(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
      if (!slug) {
        throw new ValidationError("Restaurant slug is required");
      }

      const result = await publicRestaurantService.getPublicRestaurantCategories(slug);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  async getMenuItems(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const slug = Array.isArray(req.params.slug) ? req.params.slug[0] : req.params.slug;
      if (!slug) {
        throw new ValidationError("Restaurant slug is required");
      }

      const categoryId = typeof req.query.categoryId === "string" ? req.query.categoryId : undefined;
      const search = typeof req.query.search === "string" ? req.query.search : undefined;

      const result = await publicRestaurantService.getPublicRestaurantMenuItems(slug, {
        categoryId,
        search,
      });

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }
}

export const publicRestaurantController = new PublicRestaurantController();

