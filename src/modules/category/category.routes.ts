import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { categoryController } from "./category.controller.js";

export const categoryRouter = Router();

// Strictly restricted to authenticated restaurant staff (Owner or Manager)
categoryRouter.use(
  authenticate,
  requireRole(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER)
);

categoryRouter.post("/", (req, res, next) => categoryController.create(req, res, next));
categoryRouter.get("/", (req, res, next) => categoryController.getAll(req, res, next));
categoryRouter.get("/:id", (req, res, next) => categoryController.getById(req, res, next));
categoryRouter.patch("/:id", (req, res, next) => categoryController.update(req, res, next));
categoryRouter.delete("/:id", (req, res, next) => categoryController.delete(req, res, next));

