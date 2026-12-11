import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { restaurantOrderController } from "./restaurant.order.controller.js";

export const restaurantOrderRouter = Router();

// Strictly protect restaurant sub-order routes: Requires ADMIN, RESTAURANT_OWNER, or RESTAURANT_MANAGER
restaurantOrderRouter.use(
  authenticate,
  requireRole(UserRole.ADMIN, UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER)
);

// List restaurant sub-orders for authenticated restaurant tenant (Owner and Manager only)
restaurantOrderRouter.get(
  "/",
  requireRole(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER),
  (req, res, next) => restaurantOrderController.listSubOrders(req, res, next)
);

// Get single sub-order details
restaurantOrderRouter.get("/:id", (req, res, next) =>
  restaurantOrderController.getById(req, res, next)
);

// Transition sub-order status
restaurantOrderRouter.patch("/:id/status", (req, res, next) =>
  restaurantOrderController.updateStatus(req, res, next)
);

