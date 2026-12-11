import type { Request, Response, NextFunction } from "express";
import { addressService } from "./address.service.js";
import {
  createAddressSchema,
  updateAddressSchema,
  addressIdParamSchema,
} from "./address.validation.js";
import { UnauthorizedError, ValidationError } from "../../utils/errors.js";

export class AddressController {
  async create(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const parsed = createAddressSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new ValidationError("Invalid address data", parsed.error.issues);
      }

      const address = await addressService.createAddress(req.user.id, parsed.data);

      res.status(201).json({
        success: true,
        message: "Address created successfully",
        data: { address },
      });
    } catch (err) {
      next(err);
    }
  }

  async list(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const addresses = await addressService.getAddresses(req.user.id);

      res.status(200).json({
        success: true,
        data: { addresses },
      });
    } catch (err) {
      next(err);
    }
  }

  async update(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = addressIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid address ID parameter", paramParsed.error.issues);
      }

      const bodyParsed = updateAddressSchema.safeParse(req.body);
      if (!bodyParsed.success) {
        throw new ValidationError("Invalid address update data", bodyParsed.error.issues);
      }

      const address = await addressService.updateAddress(
        req.user.id,
        paramParsed.data.id,
        bodyParsed.data
      );

      res.status(200).json({
        success: true,
        message: "Address updated successfully",
        data: { address },
      });
    } catch (err) {
      next(err);
    }
  }

  async delete(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw new UnauthorizedError("Authentication required", "UNAUTHORIZED");
      }

      const paramParsed = addressIdParamSchema.safeParse(req.params);
      if (!paramParsed.success) {
        throw new ValidationError("Invalid address ID parameter", paramParsed.error.issues);
      }

      await addressService.deleteAddress(req.user.id, paramParsed.data.id);

      res.status(200).json({
        success: true,
        message: "Address deleted successfully",
      });
    } catch (err) {
      next(err);
    }
  }
}

export const addressController = new AddressController();

