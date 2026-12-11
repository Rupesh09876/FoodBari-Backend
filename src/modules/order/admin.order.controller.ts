import type { Request, Response, NextFunction } from "express";
import { orderService } from "./order.service.js";
import { orderIdParamSchema } from "./order.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class AdminOrderController {
  /**
   * Forwards eligible pending sub-orders of a verified order to restaurants.
   */
  async forwardOrder(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = orderIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid order ID parameter", paramParsed.error.issues);
      }

      const order = await orderService.forwardOrder(
        req.user.id,
        paramParsed.data.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Order forwarded to restaurants successfully",
        data: {
          order,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const adminOrderController = new AdminOrderController();

