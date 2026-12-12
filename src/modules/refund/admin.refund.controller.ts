import type { Request, Response, NextFunction } from "express";
import { refundService } from "./refund.service.js";
import {
  refundIdParamSchema,
  completeRefundSchema,
  failRefundSchema,
  cancelRefundSchema,
  listRefundsQuerySchema,
} from "./refund.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class AdminRefundController {
  /**
   * Lists refund requests with optional status/payment/order filters and pagination.
   */
  async listRefunds(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const queryParsed = listRefundsQuerySchema.safeParse(req.query);
      if (!queryParsed.success) {
        throw new ValidationError("Invalid refund query parameters", queryParsed.error.issues);
      }

      const result = await refundService.listRefundRequests(queryParsed.data);

      res.status(200).json({
        success: true,
        data: {
          refunds: result.refunds,
          pagination: {
            total: result.total,
            page: queryParsed.data.page,
            limit: queryParsed.data.limit,
            totalPages: result.totalPages,
          },
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Retrieves single refund request details with payment, parent order, and ledger transaction context.
   */
  async getRefundById(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const refund = await refundService.getRefundById(paramParsed.data.id);

      res.status(200).json({
        success: true,
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Transitions a refund request from PENDING to PROCESSING.
   */
  async processRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const refund = await refundService.processRefund(
        req.user.id,
        paramParsed.data.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Refund request is now processing",
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Atomically completes a refund request:
   * PROCESSING -> COMPLETED, creates append-only REFUND transaction, recalculates payment,
   * synchronizes parent order state, and writes audit logs.
   */
  async completeRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = completeRefundSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid refund completion data", bodyParsed.error.issues);
      }

      const refund = await refundService.completeRefund(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Refund completed and payment transaction recorded successfully",
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Transitions a refund request from PROCESSING to FAILED.
   * Releases pending refund commitment without mutating payment transactions.
   */
  async failRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = failRefundSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid refund failure data", bodyParsed.error.issues);
      }

      const refund = await refundService.failRefund(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Refund marked as failed and commitments released",
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Retries a previously FAILED refund request:
   * FAILED -> PROCESSING, re-reserves refundable funds, and reassigns processor.
   */
  async retryRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const refund = await refundService.retryRefund(
        req.user.id,
        paramParsed.data.id,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Refund retry initiated and commitments re-reserved",
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }

  /**
   * Cancels a previously FAILED refund request:
   * Preserves status FAILED (preserving DB enum) and stores archival cancellation reason.
   */
  async cancelRefund(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = refundIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid refund request ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = cancelRefundSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid refund cancellation data", bodyParsed.error.issues);
      }

      const refund = await refundService.cancelRefund(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data,
        req.ip
      );

      res.status(200).json({
        success: true,
        message: "Refund request cancelled and archived",
        data: {
          refund,
        },
      });
    } catch (err) {
      next(err);
    }
  }
}

export const adminRefundController = new AdminRefundController();

