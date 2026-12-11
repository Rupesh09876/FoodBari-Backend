import { Router } from "express";
import { publicRestaurantController } from "./public.restaurant.controller.js";

export const publicRestaurantRouter = Router();

// Public unauthenticated catalog endpoints
publicRestaurantRouter.get("/", (req, res, next) =>
  publicRestaurantController.getAll(req, res, next)
);
publicRestaurantRouter.get("/:slug", (req, res, next) =>
  publicRestaurantController.getBySlug(req, res, next)
);
publicRestaurantRouter.get("/:slug/categories", (req, res, next) =>
  publicRestaurantController.getCategories(req, res, next)
);
publicRestaurantRouter.get("/:slug/menu-items", (req, res, next) =>
  publicRestaurantController.getMenuItems(req, res, next)
);

