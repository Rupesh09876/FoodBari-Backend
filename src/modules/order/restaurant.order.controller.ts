import type { Request, Response, NextFunction } from "express";
import { orderService } from "./order.service.js";
import {
  subOrderIdParamSchema,
  subOrderStatusTransitionSchema,
  restaurantSubOrdersQuerySchema,
} from "./order.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class RestaurantOrderController {
  /**
   * Lists sub-orders belonging to the authenticated restaurant tenant with pagination and filters.
   */
  async listSubOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const queryParsed = restaurantSubOrdersQuerySchema.safeParse(req.query);
      if (!queryParsed.success) {
        throw new ValidationError("Invalid query parameters", queryParsed.error.issues);
      }

      const result = await orderService.listRestaurantSubOrders(req.user, queryParsed.data);

      res.status(200).json({
        success: true,
        data: {
          subOrders: result.subOrders,
          pagination: {
            total: result.total,
            page: result.page,
            limit: result.limit,
            totalPages: result.totalPages,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Retrieves sub-order details scoped to restaurant tenant or admin.
   */
  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = subOrderIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid sub-order ID parameter", paramParsed.error.issues);
      }

      const subOrder = await orderService.getSubOrderById(req.user, paramParsed.data.id);

      res.status(200).json({
        success: true,
        data: {
          subOrder,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Transitions sub-order state according to V2.5 rules.
   */
  async updateStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = subOrderIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid sub-order ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = subOrderStatusTransitionSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid status transition payload", bodyParsed.error.issues);
      }

      const subOrder = await orderService.updateSubOrderStatus(
        req.user,
        paramParsed.data.id,
        bodyParsed.data.status,
        bodyParsed.data.reason,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: `Sub-order transitioned to ${bodyParsed.data.status} successfully`,
        data: {
          subOrder,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const restaurantOrderController = new RestaurantOrderController();

