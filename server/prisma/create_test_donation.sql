-- ==============================================================================
-- FOODRESCUE 2.0: DIRECT TEST DONATION CREATION IN NEON POSTGRESQL
-- Matches the exact schema, constraints, and GET /api/donations/available filter.
-- ==============================================================================

DO $$
DECLARE
    v_donor_id TEXT;
    v_donor_name TEXT;
    v_donor_org TEXT;
    v_donor_addr TEXT;
    v_donation_id TEXT := gen_random_uuid()::TEXT;
    v_now TIMESTAMP := CURRENT_TIMESTAMP;
    v_deadline TIMESTAMP := CURRENT_TIMESTAMP + INTERVAL '48 hours';
BEGIN
    -- 1. Locate the donor account: Prioritize exact 'Green Kitchen' -> contains 'Green Kitchen' -> contains 'Green'
    SELECT id, name, organization, address
    INTO v_donor_id, v_donor_name, v_donor_org, v_donor_addr
    FROM "User"
    WHERE role = 'DONOR'
      AND (
        LOWER(COALESCE(organization, '')) LIKE '%green%'
        OR LOWER(COALESCE(name, '')) LIKE '%green%'
        OR LOWER(COALESCE(email, '')) LIKE '%green%'
      )
    ORDER BY 
        CASE 
            WHEN LOWER(COALESCE(organization, '')) = 'green kitchen' THEN 1
            WHEN LOWER(COALESCE(name, '')) = 'green kitchen' THEN 2
            WHEN LOWER(COALESCE(organization, '')) LIKE '%green kitchen%' THEN 3
            WHEN LOWER(COALESCE(name, '')) LIKE '%green kitchen%' THEN 4
            WHEN LOWER(COALESCE(organization, '')) LIKE '%green%' THEN 5
            WHEN LOWER(COALESCE(email, '')) LIKE '%green%' THEN 6
            ELSE 10
        END,
        "createdAt" ASC
    LIMIT 1;

    IF v_donor_id IS NULL THEN
        RAISE EXCEPTION 'Could not find an exact or sufficiently reliable Green Kitchen donor account in the User table. Aborting to avoid assigning to an unrelated donor.';
    END IF;

    -- 2. Insert exactly one fresh test donation (Vegetable Biryani, 2 kg, AVAILABLE, 48h)
    INSERT INTO "Donation" (
        "id",
        "donorId",
        "title",
        "category",
        "quantity",
        "quantityNumeric",
        "description",
        "dietaryInfo",
        "storageRequirement",
        "preparationDate",
        "collectionDeadline",
        "pickupLocation",
        "pickupInstructions",
        "status",
        "imageUrl",
        "createdAt",
        "updatedAt"
    ) VALUES (
        v_donation_id,
        v_donor_id,
        'Vegetable Biryani',
        'Cooked Meals',
        '2 kg',
        2.0,
        'Freshly prepared fragrant vegetable biryani made with aged basmati rice, seasonal garden vegetables, paneer cubes, and mild aromatic spices. Sealed in food-grade insulated containers.',
        'Vegetarian',
        'Keep Warm (above 60°C) or Refrigerate under 4°C within 2 hours',
        v_now,
        v_deadline,
        COALESCE(v_donor_addr, '452 Elm Street, Downtown Dining District, Bengaluru'),
        'Collect from the dispatch counter. Please present verified NGO credentials on arrival.',
        'AVAILABLE',
        'https://images.unsplash.com/photo-1563379091339-03b21ab4a4f8?auto=format&fit=crop&w=800&q=80',
        v_now,
        v_now
    );

    -- 3. Insert ActivityLog audit trail
    INSERT INTO "ActivityLog" (
        "id",
        "userId",
        "action",
        "details",
        "createdAt"
    ) VALUES (
        gen_random_uuid()::TEXT,
        v_donor_id,
        'DONATION_CREATED',
        'Donor "' || v_donor_name || '" (' || COALESCE(v_donor_org, 'N/A') || ') created test food listing: "Vegetable Biryani" (2 kg)',
        v_now
    );

    RAISE NOTICE 'SUCCESS: Created Vegetable Biryani test donation [ID: %] under donor "%" (%)', v_donation_id, v_donor_name, COALESCE(v_donor_org, 'N/A');
END $$;

-- 4. Immediate Verification Query (reflects what GET /api/donations/available returns)
SELECT 
    d.id AS "donation_id",
    d.title AS "food_title",
    d.category,
    d.quantity,
    d."quantityNumeric" AS "quantity_kg",
    d.status,
    d."preparationDate" AS "created_at",
    d."collectionDeadline" AS "pickup_deadline",
    u.name AS "donor_name",
    COALESCE(u.organization, 'N/A') AS "donor_organization",
    u.email AS "donor_email",
    d."pickupLocation" AS "pickup_location"
FROM "Donation" d
JOIN "User" u ON d."donorId" = u.id
WHERE d.title = 'Vegetable Biryani' 
  AND d.status = 'AVAILABLE'
  AND d."collectionDeadline" > CURRENT_TIMESTAMP
ORDER BY d."createdAt" DESC
LIMIT 1;
