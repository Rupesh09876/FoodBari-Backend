-- AlterTable
ALTER TABLE "menu_items" ADD COLUMN     "image_storage_id" VARCHAR(255),
ADD COLUMN     "image_url" TEXT;

-- AlterTable
ALTER TABLE "restaurants" ADD COLUMN     "cover_image_storage_id" VARCHAR(255),
ADD COLUMN     "cover_image_url" TEXT,
ADD COLUMN     "logo_storage_id" VARCHAR(255),
ADD COLUMN     "logo_url" TEXT;
