import type { Request, Response, NextFunction } from "express";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";
import {
  createRestaurantSchema,
  updateRestaurantSchema,
  provisionStaffSchema,
  restaurantQuerySchema,
} from "./restaurant.validation.js";
import { adminRestaurantService } from "./admin.restaurant.service.js";

export class AdminRestaurantController {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required");
      }

      const parsed = createRestaurantSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid restaurant creation data", parsed.error.issues);
      }

      const restaurant = await adminRestaurantService.createRestaurant(
        parsed.data,
        req.user.id,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Restaurant created successfully",
        data: { restaurant },
      });
    } catch (err) {
      next(err);
    }
  }

  async getAll(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = restaurantQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new ValidationError("Invalid query parameters", parsed.error.issues);
      }

      const result = await adminRestaurantService.getRestaurants(parsed.data);

      res.status(200).json({
        success: true,
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Restaurant ID is required");
      }

      const restaurant = await adminRestaurantService.getRestaurantById(id);

      res.status(200).json({
        success: true,
        data: { restaurant },
      });
    } catch (err) {
      next(err);
    }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required");
      }

      const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
      if (!id) {
        throw new ValidationError("Restaurant ID is required");
      }

      const parsed = updateRestaurantSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid restaurant update data", parsed.error.issues);
      }

      const restaurant = await adminRestaurantService.updateRestaurant(
        id,
        parsed.data,
        req.user.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Restaurant updated successfully",
        data: { restaurant },
      });
    } catch (err) {
      next(err);
    }
  }

  async provisionStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required");
      }

      const restaurantId = Array.isArray(req.params.restaurantId)
        ? req.params.restaurantId[0]
        : req.params.restaurantId;
      if (!restaurantId) {
        throw new ValidationError("Restaurant ID is required");
      }

      const parsed = provisionStaffSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid staff provisioning data", parsed.error.issues);
      }

      const result = await adminRestaurantService.provisionStaff(
        restaurantId,
        parsed.data,
        req.user.id,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Staff member provisioned successfully",
        data: result,
      });
    } catch (err) {
      next(err);
    }
  }

  async getStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const restaurantId = Array.isArray(req.params.restaurantId)
        ? req.params.restaurantId[0]
        : req.params.restaurantId;
      if (!restaurantId) {
        throw new ValidationError("Restaurant ID is required");
      }

      const staff = await adminRestaurantService.getRestaurantStaff(restaurantId);

      res.status(200).json({
        success: true,
        data: { staff },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const adminRestaurantController = new AdminRestaurantController();

