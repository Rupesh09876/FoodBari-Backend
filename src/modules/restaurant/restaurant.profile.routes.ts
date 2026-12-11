import { Router } from "express";
import { authenticate } from "../../middleware/authenticate.js";
import { requireRole } from "../../middleware/authorize.js";
import { UserRole } from "../../generated/prisma/enums.js";
import { restaurantProfileController } from "./restaurant.profile.controller.js";
import { imageUploadMiddleware } from "../../utils/storage.js";

export const restaurantProfileRouter = Router();

// Strictly restricted to authenticated restaurant staff (Owner, Manager) or Platform Admin
restaurantProfileRouter.use(
  authenticate,
  requireRole(UserRole.RESTAURANT_OWNER, UserRole.RESTAURANT_MANAGER, UserRole.ADMIN)
);

// Profile metadata
restaurantProfileRouter.get("/", (req, res, next) =>
  restaurantProfileController.getProfile(req, res, next)
);
restaurantProfileRouter.patch("/", (req, res, next) =>
  restaurantProfileController.updateProfile(req, res, next)
);

// Logo / Profile Image
restaurantProfileRouter.post(
  "/logo",
  imageUploadMiddleware.single("logo"),
  (req, res, next) => restaurantProfileController.uploadLogo(req, res, next)
);
restaurantProfileRouter.delete("/logo", (req, res, next) =>
  restaurantProfileController.removeLogo(req, res, next)
);

// Cover / Banner Image
restaurantProfileRouter.post(
  "/cover",
  imageUploadMiddleware.single("cover"),
  (req, res, next) => restaurantProfileController.uploadCover(req, res, next)
);
restaurantProfileRouter.delete("/cover", (req, res, next) =>
  restaurantProfileController.removeCover(req, res, next)
);

