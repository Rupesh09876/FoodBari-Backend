import { Router } from "express";
import { authRateLimiter } from "../../middleware/authRateLimiter.js";
import { authenticate } from "../../middleware/authenticate.js";
import { imageUploadMiddleware } from "../../utils/storage.js";
import { authController } from "./auth.controller.js";

export const authRouter = Router();

// Apply dedicated authentication rate limiting
authRouter.use(authRateLimiter);

// Public Authentication Endpoints
authRouter.post("/register", (req, res, next) => authController.register(req, res, next));
authRouter.post("/login", (req, res, next) => authController.login(req, res, next));
authRouter.post("/refresh", (req, res, next) => authController.refresh(req, res, next));
authRouter.post("/logout", (req, res, next) => authController.logout(req, res, next));

// Authenticated Endpoints
authRouter.get("/me", authenticate, (req, res, next) => authController.me(req, res, next));
authRouter.post("/change-password", authenticate, (req, res, next) =>
  authController.changePassword(req, res, next)
);

// Profile and Avatar Management Endpoints
authRouter.patch("/profile", authenticate, (req, res, next) =>
  authController.updateProfile(req, res, next)
);
authRouter.post(
  "/profile/avatar",
  authenticate,
  imageUploadMiddleware.single("avatar"),
  (req, res, next) => authController.updateAvatar(req, res, next)
);
authRouter.delete("/profile/avatar", authenticate, (req, res, next) =>
  authController.removeAvatar(req, res, next)
);

