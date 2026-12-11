import type { Request, Response, NextFunction } from "express";
import { orderService } from "./order.service.js";
import {
  checkoutSchema,
  orderIdParamSchema,
  orderPaginationSchema,
} from "./order.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class OrderController {
  /**
   * Places a new order or safely replays an idempotent order request.
   */
  async checkout(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const idempotencyKey = req.header("Idempotency-Key");
      if (!idempotencyKey || typeof idempotencyKey !== "string" || !idempotencyKey.trim()) {
        throw new ValidationError("Missing or invalid Idempotency-Key header", [
          { path: ["headers", "Idempotency-Key"], message: "Idempotency-Key header is required" },
        ]);
      }

      const parsed = checkoutSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid checkout data", parsed.error.issues);
      }

      const result = await orderService.checkout(
        req.user.id,
        idempotencyKey.trim(),
        parsed.data,
        req.ip
      );

      if (result.isReplay) {
        res.setHeader("X-Cache-Lookup", "HIT-IDEMPOTENT");
        res.status(200).json({
          success: true,
          message: "Order retrieved from idempotent cache",
          data: {
            order: result.order,
          },
        });
        return;
      }

      res.status(201).json({
        success: true,
        message: "Order placed successfully",
        data: {
          order: result.order,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Returns order history for the authenticated customer.
   */
  async myOrders(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paginationParsed = orderPaginationSchema.safeParse(req.query);
      const { page, limit } = paginationParsed.success
        ? paginationParsed.data
        : { page: 1, limit: 10 };

      const result = await orderService.getMyOrders(req.user.id, page, limit);

      res.status(200).json({
        success: true,
        data: {
          orders: result.orders,
          pagination: {
            total: result.total,
            page,
            limit,
            totalPages: result.totalPages,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Retrieves a single order by ID belonging to the authenticated customer.
   */
  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = orderIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid order ID parameter", paramParsed.error.issues);
      }

      const order = await orderService.getOrderById(req.user.id, paramParsed.data.id);

      res.status(200).json({
        success: true,
        data: {
          order,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Initiates WhatsApp coordination, transitioning order to PAYMENT_PENDING.
   */
  async initiateWhatsApp(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = orderIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid order ID parameter", paramParsed.error.issues);
      }

      const order = await orderService.initiateWhatsApp(
        req.user.id,
        paramParsed.data.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "WhatsApp coordination initiated",
        data: {
          order,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const orderController = new OrderController();

