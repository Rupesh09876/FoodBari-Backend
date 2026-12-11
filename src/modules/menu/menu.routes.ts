import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { menuController } from "./menu.controller.js";
import { imageUploadMiddleware } from "../../utils/storage.js";

export const menuItemRouter = Router();

// Strictly restricted to authenticated restaurant staff (Owner or Manager)
menuItemRouter.use(
  authenticate,
  requireRole(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER)
);

menuItemRouter.post("/", (req, res, next) => menuController.create(req, res, next));
menuItemRouter.get("/", (req, res, next) => menuController.getAll(req, res, next));
menuItemRouter.get("/:id", (req, res, next) => menuController.getById(req, res, next));
menuItemRouter.patch("/:id", (req, res, next) => menuController.update(req, res, next));
menuItemRouter.delete("/:id", (req, res, next) => menuController.delete(req, res, next));

// Dedicated image upload & removal endpoints
menuItemRouter.post(
  "/:id/image",
  imageUploadMiddleware.single("image"),
  (req, res, next) => menuController.uploadImage(req, res, next)
);
menuItemRouter.delete("/:id/image", (req, res, next) =>
  menuController.removeImage(req, res, next)
);

