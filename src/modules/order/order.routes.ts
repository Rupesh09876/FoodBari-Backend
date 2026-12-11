import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { orderController } from "./order.controller.js";

export const orderRouter = Router();

// Strictly protect all order routes: Requires authenticated CUSTOMER user
orderRouter.use(authenticate, requireRole(UserRole.CUSTOMER));

// Checkout endpoint
orderRouter.post("/checkout", (req, res, next) => orderController.checkout(req, res, next));

// My Orders history (must precede parameterized /:id route)
orderRouter.get("/my-orders", (req, res, next) => orderController.myOrders(req, res, next));

// Single order details
orderRouter.get("/:id", (req, res, next) => orderController.getById(req, res, next));

// WhatsApp coordination trigger
orderRouter.post("/:id/initiate-whatsapp", (req, res, next) =>
  orderController.initiateWhatsApp(req, res, next)
);

