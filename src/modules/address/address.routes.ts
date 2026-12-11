import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { addressController } from "./address.controller.js";

export const addressRouter = Router();

// Strictly protect all address routes: Requires authenticated CUSTOMER user
addressRouter.use(authenticate, requireRole(UserRole.CUSTOMER));

addressRouter.post("/", (req, res, next) => addressController.create(req, res, next));
addressRouter.get("/", (req, res, next) => addressController.list(req, res, next));
addressRouter.patch("/:id", (req, res, next) => addressController.update(req, res, next));
addressRouter.delete("/:id", (req, res, next) => addressController.delete(req, res, next));

