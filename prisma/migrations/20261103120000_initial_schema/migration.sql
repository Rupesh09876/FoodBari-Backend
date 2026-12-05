-- FoodBare V2.5 Initial Production Migration
-- Migration Name: 20261103120000_initial_schema

-- Enable pgcrypto for gen_random_uuid()
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum: user_role_enum
CREATE TYPE "user_role_enum" AS ENUM ('ADMIN', 'RESTAURANT_OWNER', 'RESTAURANT_MANAGER', 'CUSTOMER');

-- CreateEnum: parent_order_status_enum
CREATE TYPE "parent_order_status_enum" AS ENUM (
    'SUBMITTED_WHATSAPP_PENDING',
    'PAYMENT_PENDING',
    'PAYMENT_VERIFIED',
    'IN_FULFILLMENT',
    'PARTIALLY_DELIVERED',
    'DELIVERED',
    'PARTIALLY_FULFILLED_CLOSED',
    'CANCELLED_NO_PAYMENT',
    'CANCELLED_REFUNDED',
    'CANCELLED_REFUND_PENDING'
);

-- CreateEnum: sub_order_status_enum
CREATE TYPE "sub_order_status_enum" AS ENUM (
    'PENDING_FORWARD',
    'FORWARDED_TO_RESTAURANT',
    'ACCEPTED',
    'REJECTED',
    'PREPARING',
    'READY_FOR_DELIVERY',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'CANCELLED'
);

-- CreateEnum: payment_verification_status_enum
CREATE TYPE "payment_verification_status_enum" AS ENUM (
    'PENDING',
    'PARTIALLY_PAID',
    'VERIFIED',
    'OVERPAID',
    'PARTIALLY_REFUNDED',
    'REFUNDED',
    'FAILED'
);

-- CreateEnum: payment_method_enum
CREATE TYPE "payment_method_enum" AS ENUM ('ESEWA', 'KHALTI', 'BANK_TRANSFER', 'OTHER_MANUAL');

-- CreateEnum: transaction_type_enum
CREATE TYPE "transaction_type_enum" AS ENUM ('RECEIPT', 'REVERSAL', 'REFUND');

-- CreateEnum: adjustment_direction_enum
CREATE TYPE "adjustment_direction_enum" AS ENUM ('INCREASE', 'DECREASE');

-- CreateEnum: refund_request_status_enum
CREATE TYPE "refund_request_status_enum" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED');

-- CreateTable: restaurants
CREATE TABLE "restaurants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "name" VARCHAR(255) NOT NULL,
    "slug" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(50) NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "district" VARCHAR(100) NOT NULL,
    "address_line" TEXT NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "max_delivery_radius_km" DECIMAL(5,2) NOT NULL DEFAULT 10.00,
    "delivery_enabled" BOOLEAN NOT NULL DEFAULT true,
    "delivery_charge" DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable: users
CREATE TABLE "users" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "email" VARCHAR(255) NOT NULL,
    "phone" VARCHAR(50) NOT NULL,
    "password_hash" VARCHAR(255) NOT NULL,
    "role" "user_role_enum" NOT NULL DEFAULT 'CUSTOMER',
    "token_version" INTEGER NOT NULL DEFAULT 0,
    "first_login_must_change_password" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "restaurant_id" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable: refresh_tokens
CREATE TABLE "refresh_tokens" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID NOT NULL,
    "token_hash" VARCHAR(255) NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "revoked" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable: customer_addresses
CREATE TABLE "customer_addresses" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "address_line" TEXT NOT NULL,
    "landmark" VARCHAR(255),
    "district" VARCHAR(100) NOT NULL,
    "latitude" DECIMAL(9,6) NOT NULL,
    "longitude" DECIMAL(9,6) NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable: categories
CREATE TABLE "categories" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "restaurant_id" UUID NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "display_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable: menu_items
CREATE TABLE "menu_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "restaurant_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "description" TEXT,
    "price" DECIMAL(10,2) NOT NULL,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable: customer_favorite_restaurants
CREATE TABLE "customer_favorite_restaurants" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_favorite_restaurants_pkey" PRIMARY KEY ("id")
);

-- CreateTable: customer_favorite_items
CREATE TABLE "customer_favorite_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "menu_item_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_favorite_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable: parent_orders
CREATE TABLE "parent_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "idempotency_key" VARCHAR(100) NOT NULL,
    "request_fingerprint" VARCHAR(64) NOT NULL,
    "delivery_address_snapshot" JSONB NOT NULL,
    "total_amount" DECIMAL(10,2) NOT NULL,
    "parent_order_status" "parent_order_status_enum" NOT NULL DEFAULT 'SUBMITTED_WHATSAPP_PENDING',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "parent_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable: restaurant_sub_orders
CREATE TABLE "restaurant_sub_orders" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "parent_order_id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "sub_order_status" "sub_order_status_enum" NOT NULL DEFAULT 'PENDING_FORWARD',
    "restaurant_name_snapshot" VARCHAR(255) NOT NULL,
    "subtotal_amount" DECIMAL(10,2) NOT NULL,
    "delivery_charge" DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    "total_amount" DECIMAL(10,2) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "restaurant_sub_orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable: order_items
CREATE TABLE "order_items" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sub_order_id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "menu_item_id" UUID NOT NULL,
    "item_name_snapshot" VARCHAR(255) NOT NULL,
    "unit_price_snapshot" DECIMAL(10,2) NOT NULL,
    "quantity" INTEGER NOT NULL,
    "total_price" DECIMAL(10,2) NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable: payments
CREATE TABLE "payments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "parent_order_id" UUID NOT NULL,
    "base_expected_amount" DECIMAL(10,2) NOT NULL,
    "verification_status" "payment_verification_status_enum" NOT NULL DEFAULT 'PENDING',
    "verified_by" UUID,
    "verified_at" TIMESTAMPTZ,
    "admin_notes" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable: payment_adjustments
CREATE TABLE "payment_adjustments" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "payment_id" UUID NOT NULL,
    "direction" "adjustment_direction_enum" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "applied_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_adjustments_pkey" PRIMARY KEY ("id")
);

-- CreateTable: refund_requests
CREATE TABLE "refund_requests" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "payment_id" UUID NOT NULL,
    "parent_order_id" UUID NOT NULL,
    "sub_order_id" UUID,
    "amount" DECIMAL(10,2) NOT NULL,
    "reason" TEXT NOT NULL,
    "status" "refund_request_status_enum" NOT NULL DEFAULT 'PENDING',
    "requested_by" UUID NOT NULL,
    "processed_by" UUID,
    "refund_method" "payment_method_enum" NOT NULL,
    "refund_reference" VARCHAR(100),
    "failure_reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refund_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable: payment_transactions
CREATE TABLE "payment_transactions" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "payment_id" UUID NOT NULL,
    "refund_request_id" UUID,
    "target_transaction_id" UUID,
    "type" "transaction_type_enum" NOT NULL,
    "amount" DECIMAL(10,2) NOT NULL,
    "payment_method" "payment_method_enum" NOT NULL,
    "transaction_reference" VARCHAR(100) NOT NULL,
    "notes" TEXT,
    "performed_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable: reviews
CREATE TABLE "reviews" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "customer_id" UUID NOT NULL,
    "sub_order_id" UUID NOT NULL,
    "restaurant_id" UUID NOT NULL,
    "rating" INTEGER NOT NULL,
    "review_text" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reviews_pkey" PRIMARY KEY ("id")
);

-- CreateTable: audit_logs
CREATE TABLE "audit_logs" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "entity_name" VARCHAR(100) NOT NULL,
    "entity_id" UUID NOT NULL,
    "old_values" JSONB,
    "new_values" JSONB,
    "ip_address" VARCHAR(45),
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: restaurants
CREATE UNIQUE INDEX "restaurants_slug_key" ON "restaurants"("slug");
CREATE UNIQUE INDEX "restaurants_email_key" ON "restaurants"("email");

-- CreateIndex: users
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");
CREATE INDEX "users_restaurant_id_idx" ON "users"("restaurant_id");

-- CreateIndex: refresh_tokens
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex: customer_addresses
CREATE INDEX "customer_addresses_customer_id_idx" ON "customer_addresses"("customer_id");

-- CreateIndex: categories
CREATE INDEX "categories_restaurant_id_idx" ON "categories"("restaurant_id");
CREATE UNIQUE INDEX "categories_id_restaurant_id_key" ON "categories"("id", "restaurant_id");

-- CreateIndex: menu_items
CREATE INDEX "menu_items_restaurant_id_idx" ON "menu_items"("restaurant_id");
CREATE INDEX "menu_items_category_id_idx" ON "menu_items"("category_id");
CREATE UNIQUE INDEX "menu_items_id_restaurant_id_key" ON "menu_items"("id", "restaurant_id");

-- CreateIndex: customer_favorite_restaurants
CREATE UNIQUE INDEX "customer_favorite_restaurants_customer_id_restaurant_id_key" ON "customer_favorite_restaurants"("customer_id", "restaurant_id");

-- CreateIndex: customer_favorite_items
CREATE UNIQUE INDEX "customer_favorite_items_customer_id_menu_item_id_key" ON "customer_favorite_items"("customer_id", "menu_item_id");

-- CreateIndex: parent_orders
CREATE INDEX "parent_orders_customer_id_idx" ON "parent_orders"("customer_id");
CREATE INDEX "parent_orders_parent_order_status_idx" ON "parent_orders"("parent_order_status");
CREATE UNIQUE INDEX "parent_orders_customer_id_idempotency_key_key" ON "parent_orders"("customer_id", "idempotency_key");

-- CreateIndex: restaurant_sub_orders
CREATE INDEX "restaurant_sub_orders_parent_order_id_idx" ON "restaurant_sub_orders"("parent_order_id");
CREATE INDEX "restaurant_sub_orders_restaurant_id_idx" ON "restaurant_sub_orders"("restaurant_id");
CREATE INDEX "restaurant_sub_orders_sub_order_status_idx" ON "restaurant_sub_orders"("sub_order_status");
CREATE UNIQUE INDEX "restaurant_sub_orders_id_restaurant_id_key" ON "restaurant_sub_orders"("id", "restaurant_id");
CREATE UNIQUE INDEX "restaurant_sub_orders_parent_order_id_id_key" ON "restaurant_sub_orders"("parent_order_id", "id");

-- CreateIndex: order_items
CREATE INDEX "order_items_sub_order_id_idx" ON "order_items"("sub_order_id");

-- CreateIndex: payments
CREATE UNIQUE INDEX "payments_parent_order_id_key" ON "payments"("parent_order_id");
CREATE INDEX "payments_verification_status_idx" ON "payments"("verification_status");
CREATE UNIQUE INDEX "payments_parent_order_id_id_key" ON "payments"("parent_order_id", "id");

-- CreateIndex: payment_adjustments
CREATE INDEX "payment_adjustments_payment_id_idx" ON "payment_adjustments"("payment_id");

-- CreateIndex: refund_requests
CREATE INDEX "refund_requests_payment_id_idx" ON "refund_requests"("payment_id");
CREATE INDEX "refund_requests_status_idx" ON "refund_requests"("status");
CREATE UNIQUE INDEX "refund_requests_id_payment_id_key" ON "refund_requests"("id", "payment_id");

-- CreateIndex: payment_transactions
CREATE UNIQUE INDEX "payment_transactions_refund_request_id_key" ON "payment_transactions"("refund_request_id");
CREATE INDEX "payment_transactions_payment_id_idx" ON "payment_transactions"("payment_id");
CREATE INDEX "payment_transactions_target_transaction_id_idx" ON "payment_transactions"("target_transaction_id");

-- CreateIndex: reviews
CREATE UNIQUE INDEX "reviews_sub_order_id_key" ON "reviews"("sub_order_id");
CREATE INDEX "reviews_restaurant_id_idx" ON "reviews"("restaurant_id");
CREATE INDEX "reviews_customer_id_idx" ON "reviews"("customer_id");
CREATE UNIQUE INDEX "reviews_customer_id_sub_order_id_key" ON "reviews"("customer_id", "sub_order_id");
CREATE UNIQUE INDEX "reviews_sub_order_id_restaurant_id_key" ON "reviews"("sub_order_id", "restaurant_id");

-- CreateIndex: audit_logs
CREATE INDEX "audit_logs_entity_name_entity_id_idx" ON "audit_logs"("entity_name", "entity_id");

-- AddForeignKey: users
ALTER TABLE "users" ADD CONSTRAINT "users_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: refresh_tokens
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: customer_addresses
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: categories
ALTER TABLE "categories" ADD CONSTRAINT "categories_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: menu_items
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_category_id_restaurant_id_fkey" FOREIGN KEY ("category_id", "restaurant_id") REFERENCES "categories"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: customer_favorite_restaurants
ALTER TABLE "customer_favorite_restaurants" ADD CONSTRAINT "customer_favorite_restaurants_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_favorite_restaurants" ADD CONSTRAINT "customer_favorite_restaurants_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: customer_favorite_items
ALTER TABLE "customer_favorite_items" ADD CONSTRAINT "customer_favorite_items_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_favorite_items" ADD CONSTRAINT "customer_favorite_items_menu_item_id_fkey" FOREIGN KEY ("menu_item_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey: parent_orders
ALTER TABLE "parent_orders" ADD CONSTRAINT "parent_orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: restaurant_sub_orders
ALTER TABLE "restaurant_sub_orders" ADD CONSTRAINT "restaurant_sub_orders_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "parent_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "restaurant_sub_orders" ADD CONSTRAINT "restaurant_sub_orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: order_items
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_sub_order_id_restaurant_id_fkey" FOREIGN KEY ("sub_order_id", "restaurant_id") REFERENCES "restaurant_sub_orders"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_menu_item_id_restaurant_id_fkey" FOREIGN KEY ("menu_item_id", "restaurant_id") REFERENCES "menu_items"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: payments
ALTER TABLE "payments" ADD CONSTRAINT "payments_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "parent_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payments" ADD CONSTRAINT "payments_verified_by_fkey" FOREIGN KEY ("verified_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: payment_adjustments
ALTER TABLE "payment_adjustments" ADD CONSTRAINT "payment_adjustments_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_adjustments" ADD CONSTRAINT "payment_adjustments_applied_by_fkey" FOREIGN KEY ("applied_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: refund_requests (Composite keys ensuring matching parent orders)
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_parent_order_id_payment_id_fkey" FOREIGN KEY ("parent_order_id", "payment_id") REFERENCES "payments"("parent_order_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "parent_orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_parent_order_id_sub_order_id_fkey" FOREIGN KEY ("parent_order_id", "sub_order_id") REFERENCES "restaurant_sub_orders"("parent_order_id", "id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_requested_by_fkey" FOREIGN KEY ("requested_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refund_requests" ADD CONSTRAINT "refund_requests_processed_by_fkey" FOREIGN KEY ("processed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: payment_transactions (Composite key ensuring matching payments)
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_refund_request_id_payment_id_fkey" FOREIGN KEY ("refund_request_id", "payment_id") REFERENCES "refund_requests"("id", "payment_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_target_transaction_id_fkey" FOREIGN KEY ("target_transaction_id") REFERENCES "payment_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_performed_by_fkey" FOREIGN KEY ("performed_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: reviews
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "reviews" ADD CONSTRAINT "reviews_sub_order_id_restaurant_id_fkey" FOREIGN KEY ("sub_order_id", "restaurant_id") REFERENCES "restaurant_sub_orders"("id", "restaurant_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey: audit_logs
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================================
-- CUSTOM DATABASE INTEGRITY CONSTRAINTS & BUSINESS RULES
-- ============================================================================

-- 1. Database-Level Role and Restaurant Assignment Constraint on users
ALTER TABLE "users" ADD CONSTRAINT "chk_users_role_restaurant" CHECK (
    ("role" IN ('ADMIN', 'CUSTOMER') AND "restaurant_id" IS NULL) OR
    ("role" IN ('RESTAURANT_OWNER', 'RESTAURANT_MANAGER') AND "restaurant_id" IS NOT NULL)
);

-- 2. Transaction Shape Constraint on payment_transactions
ALTER TABLE "payment_transactions" ADD CONSTRAINT "chk_payment_transaction_shape" CHECK (
    ("type" = 'RECEIPT' AND "target_transaction_id" IS NULL AND "refund_request_id" IS NULL) OR
    ("type" = 'REVERSAL' AND "target_transaction_id" IS NOT NULL AND "refund_request_id" IS NULL) OR
    ("type" = 'REFUND' AND "refund_request_id" IS NOT NULL AND "target_transaction_id" IS NULL)
);

-- 3. Range and Positivity Constraints
ALTER TABLE "restaurants" ADD CONSTRAINT "chk_restaurants_latitude" CHECK ("latitude" BETWEEN -90.0 AND 90.0);
ALTER TABLE "restaurants" ADD CONSTRAINT "chk_restaurants_longitude" CHECK ("longitude" BETWEEN -180.0 AND 180.0);
ALTER TABLE "restaurants" ADD CONSTRAINT "chk_restaurants_max_delivery_radius" CHECK ("max_delivery_radius_km" > 0.00);
ALTER TABLE "restaurants" ADD CONSTRAINT "chk_restaurants_delivery_charge" CHECK ("delivery_charge" >= 0.00);

ALTER TABLE "customer_addresses" ADD CONSTRAINT "chk_customer_addresses_latitude" CHECK ("latitude" BETWEEN -90.0 AND 90.0);
ALTER TABLE "customer_addresses" ADD CONSTRAINT "chk_customer_addresses_longitude" CHECK ("longitude" BETWEEN -180.0 AND 180.0);

ALTER TABLE "menu_items" ADD CONSTRAINT "chk_menu_items_price" CHECK ("price" >= 0.00);

ALTER TABLE "parent_orders" ADD CONSTRAINT "chk_parent_orders_total_amount" CHECK ("total_amount" >= 0.00);

ALTER TABLE "restaurant_sub_orders" ADD CONSTRAINT "chk_restaurant_sub_orders_subtotal" CHECK ("subtotal_amount" >= 0.00);
ALTER TABLE "restaurant_sub_orders" ADD CONSTRAINT "chk_restaurant_sub_orders_delivery_charge" CHECK ("delivery_charge" >= 0.00);
ALTER TABLE "restaurant_sub_orders" ADD CONSTRAINT "chk_restaurant_sub_orders_total_amount" CHECK ("total_amount" >= 0.00);

ALTER TABLE "order_items" ADD CONSTRAINT "chk_order_items_unit_price" CHECK ("unit_price_snapshot" >= 0.00);
ALTER TABLE "order_items" ADD CONSTRAINT "chk_order_items_quantity" CHECK ("quantity" > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "chk_order_items_total_price" CHECK ("total_price" >= 0.00);

ALTER TABLE "payments" ADD CONSTRAINT "chk_payments_base_expected_amount" CHECK ("base_expected_amount" >= 0.00);

ALTER TABLE "payment_adjustments" ADD CONSTRAINT "chk_payment_adjustments_amount" CHECK ("amount" > 0.00);

ALTER TABLE "refund_requests" ADD CONSTRAINT "chk_refund_requests_amount" CHECK ("amount" > 0.00);

ALTER TABLE "payment_transactions" ADD CONSTRAINT "chk_payment_transactions_amount" CHECK ("amount" > 0.00);

ALTER TABLE "reviews" ADD CONSTRAINT "chk_reviews_rating" CHECK ("rating" BETWEEN 1 AND 5);


-- ============================================================================
-- CUSTOM FUNCTIONS AND TRIGGERS FOR FINANCIAL & LEDGER INTEGRITY
-- ============================================================================

-- Function & Trigger 1: Append-Only Protection for payment_transactions
CREATE OR REPLACE FUNCTION prevent_payment_transaction_mutation()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'payment_transactions table is strictly append-only. UPDATE and DELETE operations are prohibited.';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_protect_payment_transactions
BEFORE UPDATE OR DELETE ON "payment_transactions"
FOR EACH ROW EXECUTE FUNCTION prevent_payment_transaction_mutation();


-- Function & Trigger 2: Reversal Validation with Row-Level Locking Mutex
CREATE OR REPLACE FUNCTION validate_payment_reversal()
RETURNS TRIGGER AS $$
DECLARE
    target_rec RECORD;
    cum_reversed NUMERIC(10, 2);
BEGIN
    IF NEW.type = 'REVERSAL' THEN
        IF NEW.target_transaction_id IS NULL THEN
            RAISE EXCEPTION 'Reversal transaction must specify target_transaction_id';
        END IF;
        
        -- Acquire row-level lock on target receipt to serialize concurrent reversals
        SELECT * INTO target_rec 
        FROM payment_transactions 
        WHERE id = NEW.target_transaction_id 
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Target receipt % not found', NEW.target_transaction_id;
        END IF;
        
        IF target_rec.type != 'RECEIPT' THEN
            RAISE EXCEPTION 'Reversals can only target RECEIPT transactions';
        END IF;

        IF target_rec.payment_id != NEW.payment_id THEN
            RAISE EXCEPTION 'Target receipt does not belong to the same payment';
        END IF;

        -- Calculate cumulative reversals under the protection of the row-level lock
        SELECT COALESCE(SUM(amount), 0.00) INTO cum_reversed
        FROM payment_transactions
        WHERE target_transaction_id = NEW.target_transaction_id AND type = 'REVERSAL';

        IF (cum_reversed + NEW.amount) > target_rec.amount THEN
            RAISE EXCEPTION 'Cumulative reversals (%.2f) exceed original receipt amount (%.2f)', 
                (cum_reversed + NEW.amount), target_rec.amount;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_validate_payment_reversal
BEFORE INSERT ON "payment_transactions"
FOR EACH ROW EXECUTE FUNCTION validate_payment_reversal();


-- Function & Trigger 3: Refund Transaction Validation with COMPLETED State Mutex
CREATE OR REPLACE FUNCTION validate_payment_refund_transaction()
RETURNS TRIGGER AS $$
DECLARE
    ref_req RECORD;
BEGIN
    IF NEW.type = 'REFUND' THEN
        IF NEW.refund_request_id IS NULL THEN
            RAISE EXCEPTION 'REFUND ledger transaction must reference a refund_request_id';
        END IF;

        -- Acquire row-level lock on the refund request to verify status
        SELECT * INTO ref_req 
        FROM refund_requests 
        WHERE id = NEW.refund_request_id 
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Referenced refund request % does not exist', NEW.refund_request_id;
        END IF;

        IF ref_req.status != 'COMPLETED' THEN
            RAISE EXCEPTION 'Cannot record REFUND ledger entry for request % with status % (must be COMPLETED)', 
                NEW.refund_request_id, ref_req.status;
        END IF;

        IF NEW.amount != ref_req.amount THEN
            RAISE EXCEPTION 'REFUND transaction amount (%.2f) must match refund request amount (%.2f)', 
                NEW.amount, ref_req.amount;
        END IF;
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_validate_payment_refund_transaction
BEFORE INSERT ON "payment_transactions"
FOR EACH ROW EXECUTE FUNCTION validate_payment_refund_transaction();

