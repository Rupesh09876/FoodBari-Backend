import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { adminRestaurantController } from "./admin.restaurant.controller.js";

export const adminRestaurantRouter = Router();

// Strictly restrict all routes to platform ADMINs
adminRestaurantRouter.use(authenticate, requireRole(UserRole.ADMIN));

adminRestaurantRouter.post("/", (req, res, next) =>
  adminRestaurantController.create(req, res, next)
);
adminRestaurantRouter.get("/", (req, res, next) =>
  adminRestaurantController.getAll(req, res, next)
);
adminRestaurantRouter.get("/:id", (req, res, next) =>
  adminRestaurantController.getById(req, res, next)
);
adminRestaurantRouter.patch("/:id", (req, res, next) =>
  adminRestaurantController.update(req, res, next)
);

// Restaurant Staff Provisioning (Admin-Only)
adminRestaurantRouter.post("/:restaurantId/staff", (req, res, next) =>
  adminRestaurantController.provisionStaff(req, res, next)
);
adminRestaurantRouter.get("/:restaurantId/staff", (req, res, next) =>
  adminRestaurantController.getStaff(req, res, next)
);

