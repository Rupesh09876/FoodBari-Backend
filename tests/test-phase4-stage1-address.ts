import http from "node:http";
import { app } from "../src/app.js";
import { prisma, disconnectDatabase } from "../src/config/database.js";
import { UserRole } from "../src/generated/prisma/enums.js";
import { hashPassword } from "../src/utils/password.js";
import { signAccessToken } from "../src/utils/token.js";
import { haversineDistanceKm } from "../src/utils/geo.js";
import { UnprocessableEntityError, ValidationError } from "../src/utils/errors.js";

let server: http.Server;
let baseUrl: string;

const TEST_IDENTIFIERS = {
  customerAEmail: "p4.customer.a@foodbare.test",
  customerAPhone: "+9779844444441",
  customerBEmail: "p4.customer.b@foodbare.test",
  customerBPhone: "+9779844444442",
  adminEmail: "p4.admin@foodbare.test",
  adminPhone: "+9779844444443",
  managerEmail: "p4.manager@foodbare.test",
  managerPhone: "+9779844444444",
  restaurantSlug: "p4-stage1-restaurant",
  restaurantEmail: "p4.restaurant@foodbare.test",
};

async function cleanupStage1Data() {
  console.log("\n🧹 Running database cleanup for Stage 4.1 test entities...");
  try {
    // 1. Delete addresses for test users
    await prisma.customerAddress.deleteMany({
      where: {
        customer: {
          email: { startsWith: "p4." },
        },
      },
    });

    // 2. Delete refresh tokens for test users
    await prisma.refreshToken.deleteMany({
      where: {
        user: {
          email: { startsWith: "p4." },
        },
      },
    });

    // 3. Delete test users
    await prisma.user.deleteMany({
      where: {
        email: { startsWith: "p4." },
      },
    });

    // 4. Delete test restaurants
    await prisma.restaurant.deleteMany({
      where: {
        slug: TEST_IDENTIFIERS.restaurantSlug,
      },
    });

    const remainingAddresses = await prisma.customerAddress.count({
      where: {
        customer: {
          email: { startsWith: "p4." },
        },
      },
    });
    console.log(`✅ Stage 4.1 Cleanup complete. Remaining test addresses in DB: ${remainingAddresses}`);
  } catch (err) {
    console.error("❌ Cleanup error:", err);
  }
}

async function runStage41Tests() {
  let passedCount = 0;
  let failedCount = 0;

  function assert(condition: boolean, testName: string, detail?: string) {
    if (condition) {
      console.log(`  ✅ [PASS] ${testName}`);
      passedCount++;
    } else {
      console.error(`  ❌ [FAIL] ${testName}${detail ? ` -> ${detail}` : ""}`);
      failedCount++;
    }
  }

  try {
    console.log("=== 1. HAVERSINE GEOGRAPHICAL UTILITY UNIT TESTS ===");

    // Test 1.1: Identical coordinates return exactly 0 km
    const distZero = haversineDistanceKm(27.7172, 85.3240, 27.7172, 85.3240);
    assert(distZero === 0, "Identical coordinates return exactly 0 km");

    // Test 1.2: Known distance between Kathmandu Durbar Square and Patan Durbar Square (~3.75 km)
    // Kathmandu: 27.7042° N, 85.3068° E
    // Patan: 27.6744° N, 85.3250° E
    const ktmToPatan = haversineDistanceKm(27.7042, 85.3068, 27.6744, 85.3250);
    assert(
      ktmToPatan > 3.6 && ktmToPatan < 3.9,
      `Kathmandu to Patan distance (~3.75 km, measured: ${ktmToPatan.toFixed(3)} km)`
    );

    // Test 1.3: Known distance between London and Paris (~343.5 km)
    // London: 51.5074° N, -0.1278° W
    // Paris: 48.8566° N, 2.3522° E
    const londonToParis = haversineDistanceKm(51.5074, -0.1278, 48.8566, 2.3522);
    assert(
      londonToParis > 340 && londonToParis < 346,
      `London to Paris distance (~343.5 km, measured: ${londonToParis.toFixed(2)} km)`
    );

    // Test 1.4: International date line handling (0° N, 179° E to 0° N, -179° W is 2° along equator = ~222.39 km)
    const dateLineDist = haversineDistanceKm(0, 179, 0, -179);
    assert(
      Math.abs(dateLineDist - 222.39) < 1.0,
      `Antimeridian/date-line distance across 180° longitude (~222.39 km, measured: ${dateLineDist.toFixed(2)} km)`
    );

    // Test 1.5: Boundary coordinates (North Pole 90° to South Pole -90° is half circumference = ~20015 km)
    const poleToPole = haversineDistanceKm(90, 0, -90, 0);
    assert(
      Math.abs(poleToPole - 20015.08) < 5.0,
      `Pole to pole distance (~20015 km, measured: ${poleToPole.toFixed(1)} km)`
    );

    // Test 1.6: Boundary coordinates (-90, -180) to (90, 180)
    const maxBoundDist = haversineDistanceKm(-90, -180, 90, 180);
    assert(
      Math.abs(maxBoundDist - 20015.08) < 5.0,
      `Opposite coordinate bounds distance (~20015 km, measured: ${maxBoundDist.toFixed(1)} km)`
    );

    // Test 1.7: Invalid latitude (> 90) throws ValidationError
    let latTooHighThrown = false;
    try {
      haversineDistanceKm(91.0, 85.0, 27.0, 85.0);
    } catch (e) {
      latTooHighThrown = e instanceof ValidationError;
    }
    assert(latTooHighThrown, "Latitude > 90 throws ValidationError");

    // Test 1.8: Invalid latitude (< -90) throws ValidationError
    let latTooLowThrown = false;
    try {
      haversineDistanceKm(-90.1, 85.0, 27.0, 85.0);
    } catch (e) {
      latTooLowThrown = e instanceof ValidationError;
    }
    assert(latTooLowThrown, "Latitude < -90 throws ValidationError");

    // Test 1.9: Invalid longitude (> 180) throws ValidationError
    let lonTooHighThrown = false;
    try {
      haversineDistanceKm(27.0, 180.1, 27.0, 85.0);
    } catch (e) {
      lonTooHighThrown = e instanceof ValidationError;
    }
    assert(lonTooHighThrown, "Longitude > 180 throws ValidationError");

    // Test 1.10: Invalid longitude (< -180) throws ValidationError
    let lonTooLowThrown = false;
    try {
      haversineDistanceKm(27.0, -180.1, 27.0, 85.0);
    } catch (e) {
      lonTooLowThrown = e instanceof ValidationError;
    }
    assert(lonTooLowThrown, "Longitude < -180 throws ValidationError");

    // Test 1.11: NaN and Infinity throw ValidationError
    let nanThrown = false;
    try {
      haversineDistanceKm(NaN, 85.0, 27.0, 85.0);
    } catch (e) {
      nanThrown = e instanceof ValidationError;
    }
    assert(nanThrown, "NaN coordinate throws ValidationError");

    let infThrown = false;
    try {
      haversineDistanceKm(27.0, 85.0, Infinity, 85.0);
    } catch (e) {
      infThrown = e instanceof ValidationError;
    }
    assert(infThrown, "Infinity coordinate throws ValidationError");

    console.log("\n=== 2. HTTP 422 ERROR CLASS UNIT TESTS ===");

    const err422 = new UnprocessableEntityError(
      "Idempotency key reused with mismatched payload",
      "IDEMPOTENCY_PAYLOAD_MISMATCH",
      { originalHash: "aaa", providedHash: "bbb" }
    );
    assert(err422.statusCode === 422, "UnprocessableEntityError statusCode is 422");
    assert(err422.code === "IDEMPOTENCY_PAYLOAD_MISMATCH", "UnprocessableEntityError code is IDEMPOTENCY_PAYLOAD_MISMATCH");
    assert(err422.message === "Idempotency key reused with mismatched payload", "UnprocessableEntityError message is correct");
    assert(err422.name === "HttpError", "UnprocessableEntityError name is HttpError");

    console.log("\n=== 3. CUSTOMER ADDRESS CRUD INTEGRATION TESTS ===");

    await cleanupStage1Data();

    await new Promise<void>((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr === "object") {
          baseUrl = `http://127.0.0.1:${addr.port}`;
          console.log(`🚀 Stage 4.1 Test server started at ${baseUrl}\n`);
        }
        resolve();
      });
    });

    const defaultPasswordHash = await hashPassword("StrongPass123!");

    // Seed Restaurant
    const testRest = await prisma.restaurant.create({
      data: {
        name: "Stage 4.1 Test Restaurant",
        slug: TEST_IDENTIFIERS.restaurantSlug,
        phone: "+97714555555",
        email: TEST_IDENTIFIERS.restaurantEmail,
        district: "Kathmandu",
        addressLine: "Thamel, Kathmandu",
        latitude: 27.715,
        longitude: 85.312,
        maxDeliveryRadiusKm: 10.0,
        deliveryEnabled: true,
        deliveryCharge: 50.0,
        isActive: true,
      },
    });

    // Seed Customer A
    const customerA = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerAEmail,
        phone: TEST_IDENTIFIERS.customerAPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.CUSTOMER,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenCustomerA = signAccessToken({
      userId: customerA.id,
      email: customerA.email,
      role: customerA.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Customer B
    const customerB = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.customerBEmail,
        phone: TEST_IDENTIFIERS.customerBPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.CUSTOMER,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenCustomerB = signAccessToken({
      userId: customerB.id,
      email: customerB.email,
      role: customerB.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Admin
    const adminUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.adminEmail,
        phone: TEST_IDENTIFIERS.adminPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.ADMIN,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenAdmin = signAccessToken({
      userId: adminUser.id,
      email: adminUser.email,
      role: adminUser.role,
      restaurantId: null,
      tokenVersion: 0,
    });

    // Seed Restaurant Manager
    const managerUser = await prisma.user.create({
      data: {
        email: TEST_IDENTIFIERS.managerEmail,
        phone: TEST_IDENTIFIERS.managerPhone,
        passwordHash: defaultPasswordHash,
        role: UserRole.RESTAURANT_MANAGER,
        restaurantId: testRest.id,
        tokenVersion: 0,
        isActive: true,
        firstLoginMustChangePassword: false,
      },
    });
    const tokenManager = signAccessToken({
      userId: managerUser.id,
      email: managerUser.email,
      role: managerUser.role,
      restaurantId: testRest.id,
      tokenVersion: 0,
    });

    // Test 3.1: Customer A creates Address 1 (Standard)
    const createAddr1Res = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Ward 3, Lazimpat",
        landmark: "Near Hotel Ambassador",
        district: "Kathmandu",
        latitude: 27.7215,
        longitude: 85.3205,
        isDefault: false,
      }),
    });
    const addr1Data = (await createAddr1Res.json()) as any;
    assert(createAddr1Res.status === 201, "Customer creates Address 1 returns HTTP 201");
    assert(addr1Data.success === true, "Response indicates success");
    assert(addr1Data.data.address.addressLine === "Ward 3, Lazimpat", "Address line matches");
    assert(addr1Data.data.address.latitude === 27.7215, "Latitude parsed as number");
    assert(addr1Data.data.address.longitude === 85.3205, "Longitude parsed as number");
    assert(addr1Data.data.address.isDefault === false, "isDefault is false");
    const address1Id = addr1Data.data.address.id;

    // Test 3.2: Customer A creates Address 2 (Marked Default)
    const createAddr2Res = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Baluwatar, Ward 4",
        landmark: "Opposite Prime Minister Residence",
        district: "Kathmandu",
        latitude: 27.728,
        longitude: 85.331,
        isDefault: true,
      }),
    });
    const addr2Data = (await createAddr2Res.json()) as any;
    assert(createAddr2Res.status === 201, "Customer creates Address 2 (Default) returns HTTP 201");
    assert(addr2Data.data.address.isDefault === true, "Address 2 isDefault is true");
    const address2Id = addr2Data.data.address.id;

    // Test 3.3: Customer A lists addresses
    const listRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const listData = (await listRes.json()) as any;
    assert(listRes.status === 200, "Customer lists addresses returns HTTP 200");
    assert(listData.data.addresses.length === 2, "Customer has exactly 2 addresses");
    assert(listData.data.addresses[0].id === address2Id, "Default address (Address 2) sorted first");
    assert(listData.data.addresses[0].isDefault === true, "First address has isDefault = true");
    assert(listData.data.addresses[1].isDefault === false, "Second address has isDefault = false");

    // Test 3.4: Customer A updates Address 1 (Promote to default & change addressLine)
    const updateAddr1Res = await fetch(`${baseUrl}/api/v1/addresses/${address1Id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Ward 3, Lazimpat (North Wing)",
        isDefault: true,
      }),
    });
    const updateAddr1Data = (await updateAddr1Res.json()) as any;
    assert(updateAddr1Res.status === 200, "Customer updates Address 1 returns HTTP 200");
    assert(updateAddr1Data.data.address.addressLine === "Ward 3, Lazimpat (North Wing)", "Address line updated");
    assert(updateAddr1Data.data.address.isDefault === true, "Address 1 is now default");

    // Test 3.5: Verify Address 2 had its default cleared automatically
    const verifyListRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const verifyListData = (await verifyListRes.json()) as any;
    const addr2Updated = verifyListData.data.addresses.find((a: any) => a.id === address2Id);
    assert(addr2Updated.isDefault === false, "Address 2 automatically demoted to isDefault = false");

    // Test 3.6: Customer A deletes Address 2
    const delRes = await fetch(`${baseUrl}/api/v1/addresses/${address2Id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    assert(delRes.status === 200, "Customer deletes Address 2 returns HTTP 200");

    // Test 3.7: Customer A list has 1 remaining address
    const finalListRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenCustomerA}` },
    });
    const finalListData = (await finalListRes.json()) as any;
    assert(finalListData.data.addresses.length === 1, "Customer list has 1 remaining address");
    assert(finalListData.data.addresses[0].id === address1Id, "Remaining address is Address 1");

    console.log("\n=== 4. VALIDATION TESTS ===");

    // Test 4.1: Reject latitude > 90
    const latHighRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Invalid Latitude Test",
        district: "Kathmandu",
        latitude: 90.5,
        longitude: 85.0,
      }),
    });
    assert(latHighRes.status === 400, "Latitude > 90 rejected with HTTP 400");

    // Test 4.2: Reject latitude < -90
    const latLowRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Invalid Latitude Test",
        district: "Kathmandu",
        latitude: -91.0,
        longitude: 85.0,
      }),
    });
    assert(latLowRes.status === 400, "Latitude < -90 rejected with HTTP 400");

    // Test 4.3: Reject longitude > 180
    const lonHighRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Invalid Longitude Test",
        district: "Kathmandu",
        latitude: 27.7,
        longitude: 180.5,
      }),
    });
    assert(lonHighRes.status === 400, "Longitude > 180 rejected with HTTP 400");

    // Test 4.4: Reject longitude < -180
    const lonLowRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Invalid Longitude Test",
        district: "Kathmandu",
        latitude: 27.7,
        longitude: -181.0,
      }),
    });
    assert(lonLowRes.status === 400, "Longitude < -180 rejected with HTTP 400");

    // Test 4.5: Reject non-numeric latitude
    const strLatRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "String Latitude Test",
        district: "Kathmandu",
        latitude: "not-a-number",
        longitude: 85.0,
      }),
    });
    assert(strLatRes.status === 400, "String latitude rejected with HTTP 400");

    // Test 4.6: Reject addressLine under 3 chars
    const shortLineRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "ab",
        district: "Kathmandu",
        latitude: 27.7,
        longitude: 85.0,
      }),
    });
    assert(shortLineRes.status === 400, "AddressLine under 3 chars rejected with HTTP 400");

    // Test 4.7: Strict rejection of unknown / forbidden fields (e.g. customerId)
    const extraFieldRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({
        addressLine: "Valid Address Line",
        district: "Kathmandu",
        latitude: 27.7,
        longitude: 85.0,
        customerId: customerB.id, // Forged ownership assignment attempt
      }),
    });
    assert(extraFieldRes.status === 400, "Extra field (customerId injection) rejected with HTTP 400");

    // Test 4.8: Invalid UUID format in parameter
    const badUuidRes = await fetch(`${baseUrl}/api/v1/addresses/not-a-uuid`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerA}`,
      },
      body: JSON.stringify({ addressLine: "Valid Line" }),
    });
    assert(badUuidRes.status === 400, "Non-UUID address ID in parameter rejected with HTTP 400");

    console.log("\n=== 5. OWNERSHIP & AUTHORIZATION SECURITY TESTS ===");

    // Test 5.1: Customer B cannot see Customer A's address in list
    const custBListRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenCustomerB}` },
    });
    const custBListData = (await custBListRes.json()) as any;
    assert(custBListRes.status === 200, "Customer B lists addresses returns HTTP 200");
    assert(custBListData.data.addresses.length === 0, "Customer B has 0 addresses");

    // Test 5.2: CROSS-CUSTOMER ATTACK: Customer B attempts to PATCH Customer A's address
    const crossPatchRes = await fetch(`${baseUrl}/api/v1/addresses/${address1Id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenCustomerB}`,
      },
      body: JSON.stringify({ addressLine: "Hacked Address Line" }),
    });
    const crossPatchData = (await crossPatchRes.json()) as any;
    assert(crossPatchRes.status === 404, "Customer B updating Customer A's address rejected with HTTP 404 (No Disclosure)");
    assert(crossPatchData.error?.code === "ADDRESS_NOT_FOUND", "Error code is ADDRESS_NOT_FOUND");

    // Test 5.3: CROSS-CUSTOMER ATTACK: Customer B attempts to DELETE Customer A's address
    const crossDelRes = await fetch(`${baseUrl}/api/v1/addresses/${address1Id}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenCustomerB}` },
    });
    assert(crossDelRes.status === 404, "Customer B deleting Customer A's address rejected with HTTP 404 (No Disclosure)");

    // Test 5.4: Unauthenticated request rejected
    const unauthRes = await fetch(`${baseUrl}/api/v1/addresses`);
    assert(unauthRes.status === 401, "Unauthenticated request rejected with HTTP 401");

    // Test 5.5: Restaurant Manager cannot access customer address endpoints
    const mgrRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenManager}` },
    });
    assert(mgrRes.status === 403, "Restaurant Manager accessing customer addresses rejected with HTTP 403");

    // Test 5.6: Admin cannot access customer address endpoints
    const adminRes = await fetch(`${baseUrl}/api/v1/addresses`, {
      headers: { Authorization: `Bearer ${tokenAdmin}` },
    });
    assert(adminRes.status === 403, "Admin accessing customer addresses rejected with HTTP 403");

  } finally {
    await cleanupStage1Data();
    if (server) {
      server.close();
    }
    await disconnectDatabase();
  }

  console.log(`\n========================================`);
  console.log(`STAGE 4.1 TEST RESULTS: ${passedCount} passed, ${failedCount} failed`);
  console.log(`========================================\n`);

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStage41Tests().catch((err) => {
  console.error("Stage 4.1 Test execution failed:", err);
  process.exit(1);
});

