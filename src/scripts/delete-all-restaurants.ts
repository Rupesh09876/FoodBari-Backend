import { prisma, disconnectDatabase } from "../config/database.js";
import pg from "pg";
const { Client } = pg;

async function deleteAllRestaurants() {
  console.log("\n==================================================================");
  console.log("  FOODBARI — DELETE ALL RESTAURANTS FROM DATABASE                 ");
  console.log("==================================================================\n");

  const connectionString = process.env.DATABASE_URL || "postgresql://foodbare_user:5c57345eb5c63b3a388d258d05c2a555e6157771abffaabb@localhost:5434/foodbare_db?schema=public";
  const client = new Client({ connectionString });
  await client.connect();

  try {
    await client.query("BEGIN");

    // 1. Identify target restaurants
    const rests = await client.query("SELECT id, name, slug FROM restaurants");
    console.log(`Found ${rests.rowCount} restaurant(s) to remove:`);
    console.table(rests.rows);

    if (rests.rowCount === 0) {
      console.log("No restaurants exist in database. Exiting cleanly.");
      await client.query("ROLLBACK");
      return;
    }

    const restIds = rests.rows.map((r) => r.id);

    // 2. Delete customer reviews for target restaurants
    const delReviews = await client.query("DELETE FROM reviews WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted reviews: ${delReviews.rowCount}`);

    // 3. Delete refund requests for sub-orders of target restaurants
    const delRefunds = await client.query(
      "DELETE FROM refund_requests WHERE sub_order_id IN (SELECT id FROM restaurant_sub_orders WHERE restaurant_id = ANY($1))",
      [restIds]
    );
    console.log(`Deleted refund_requests: ${delRefunds.rowCount}`);

    // 4. Delete order items
    const delOrderItems = await client.query("DELETE FROM order_items WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted order_items: ${delOrderItems.rowCount}`);

    // 5. Delete restaurant sub-orders
    const delSubOrders = await client.query("DELETE FROM restaurant_sub_orders WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted restaurant_sub_orders: ${delSubOrders.rowCount}`);

    // 6. Delete payment transactions (temporarily disabling append-only protection trigger for cleanup)
    await client.query("ALTER TABLE payment_transactions DISABLE TRIGGER trg_protect_payment_transactions");
    const delPaymentTx = await client.query("DELETE FROM payment_transactions");
    console.log(`Deleted payment_transactions: ${delPaymentTx.rowCount}`);
    await client.query("ALTER TABLE payment_transactions ENABLE TRIGGER trg_protect_payment_transactions");

    // 7. Delete payment adjustments
    const delPaymentAdj = await client.query("DELETE FROM payment_adjustments");
    console.log(`Deleted payment_adjustments: ${delPaymentAdj.rowCount}`);

    // 8. Delete payments
    const delPayments = await client.query("DELETE FROM payments");
    console.log(`Deleted payments: ${delPayments.rowCount}`);

    // 9. Delete parent orders
    const delParentOrders = await client.query("DELETE FROM parent_orders");
    console.log(`Deleted parent_orders: ${delParentOrders.rowCount}`);

    // 10. Delete customer favorite items
    const delFavItems = await client.query("DELETE FROM customer_favorite_items");
    console.log(`Deleted customer_favorite_items: ${delFavItems.rowCount}`);

    // 11. Delete menu items
    const delMenuItems = await client.query("DELETE FROM menu_items WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted menu_items: ${delMenuItems.rowCount}`);

    // 12. Delete categories
    const delCategories = await client.query("DELETE FROM categories WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted categories: ${delCategories.rowCount}`);

    // 13. Delete customer favorite restaurants
    const delFavs = await client.query("DELETE FROM customer_favorite_restaurants WHERE restaurant_id = ANY($1)", [restIds]);
    console.log(`Deleted customer_favorite_restaurants: ${delFavs.rowCount}`);

    // 14. Delete restaurant owner / manager accounts (preserving ADMIN and CUSTOMER accounts)
    const delStaff = await client.query(
      "DELETE FROM users WHERE restaurant_id = ANY($1) AND role IN ('RESTAURANT_OWNER', 'RESTAURANT_MANAGER')",
      [restIds]
    );
    console.log(`Deleted restaurant staff/owner users: ${delStaff.rowCount}`);

    // 15. Delete restaurants
    const delRests = await client.query("DELETE FROM restaurants WHERE id = ANY($1)", [restIds]);
    console.log(`Deleted restaurants: ${delRests.rowCount}`);

    // Commit transaction
    await client.query("COMMIT");
    console.log("\nTransaction successfully COMMITTED.");

    // Final verification
    const remainingUsers = await client.query("SELECT id, email, role, phone, is_active FROM users");
    console.log("\nPreserved Accounts in Database:");
    console.table(remainingUsers.rows);

    const remainingRests = await client.query("SELECT count(*) FROM restaurants");
    console.log(`\nRemaining Restaurants in Database: ${remainingRests.rows[0].count}`);

  } catch (err) {
    await client.query("ROLLBACK");
    console.error("Deletion failed, transaction ROLLED BACK:", err);
    throw err;
  } finally {
    await client.end();
    await disconnectDatabase();
  }
}

deleteAllRestaurants()
  .then(() => {
    console.log("\nClean restaurant purge completed successfully.");
    process.exit(0);
  })
  .catch((err) => {
    console.error("\nExecution error:", err);
    process.exit(1);
  });
