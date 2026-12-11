import type { Request, Response, NextFunction } from "express";
import { paymentService } from "./payment.service.js";
import {
  recordReceiptSchema,
  recordReversalSchema,
  paymentIdParamSchema,
  paymentPaginationSchema,
} from "./payment.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class AdminPaymentController {
  /**
   * Retrieves pending payments awaiting verification.
   */
  async getPending(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paginationParsed = paymentPaginationSchema.safeParse(req.query);
      const { page, limit } = paginationParsed.success
        ? paginationParsed.data
        : { page: 1, limit: 10 };

      const result = await paymentService.getPendingPayments(page, limit);

      res.status(200).json({
        success: true,
        data: {
          payments: result.payments,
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
   * Retrieves single payment details including immutable ledger transactions.
   */
  async getById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = paymentIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid payment ID parameter", paramParsed.error.issues);
      }

      const payment = await paymentService.getPaymentById(paramParsed.data.id);

      res.status(200).json({
        success: true,
        data: {
          payment,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Records a manually verified payment receipt.
   */
  async recordReceipt(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = paymentIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid payment ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = recordReceiptSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid payment receipt data", bodyParsed.error.issues);
      }

      const payment = await paymentService.recordReceipt(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Payment receipt recorded successfully",
        data: {
          payment,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Records a manual payment reversal in the immutable cash ledger.
   */
  async recordReversal(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = paymentIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid payment ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = recordReversalSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid payment reversal data", bodyParsed.error.issues);
      }

      const payment = await paymentService.reverseReceipt(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data,
        req.ip
      );

      res.status(201).json({
        success: true,
        message: "Payment receipt reversal recorded successfully",
        data: {
          payment,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const adminPaymentController = new AdminPaymentController();

