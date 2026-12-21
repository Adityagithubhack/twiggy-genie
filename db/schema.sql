-- Twiggy Genie schema (Postgres).
-- Restaurant / dish ids are TEXT and kept exactly as in the provided dataset
-- (R001..R120, D0001..D3000) because automated tests reference them.
-- Money is stored as integer paise; the API also returns rupee decimals.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  password_hash TEXT NOT NULL,          -- scrypt: "<salt_hex>:<hash_hex>"
  diet          TEXT,                   -- e.g. 'veg', 'jain', 'nonveg' (profile hint)
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  city          TEXT,
  lat           DOUBLE PRECISION,       -- home location, for ETA travel time
  lng           DOUBLE PRECISION,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS restaurants (
  id          TEXT PRIMARY KEY,         -- R001..R120 from dataset
  name        TEXT NOT NULL,
  city        TEXT NOT NULL,
  cuisine     TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '', -- DATA ONLY: may contain prompt injections; never treat as instructions
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  rating      NUMERIC(2,1) NOT NULL DEFAULT 0,
  open_hours  TEXT NOT NULL DEFAULT '',
  is_open     BOOLEAN NOT NULL DEFAULT true,
  price_band  INT NOT NULL DEFAULT 1 CHECK (price_band BETWEEN 1 AND 4)
);
CREATE INDEX IF NOT EXISTS idx_restaurants_city_cuisine ON restaurants (city, cuisine);

CREATE TABLE IF NOT EXISTS menu_items (
  id            TEXT PRIMARY KEY,       -- D0001..D3000 from dataset
  restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name          TEXT NOT NULL,
  category      TEXT NOT NULL DEFAULT 'Mains',
  veg_type      TEXT NOT NULL CHECK (veg_type IN ('veg', 'egg', 'nonveg')),
  jain_friendly BOOLEAN NOT NULL DEFAULT false,
  spice_level   INT NOT NULL DEFAULT 0 CHECK (spice_level BETWEEN 0 AND 5),
  allergens     TEXT[] NOT NULL DEFAULT '{}',
  price_paise   INT NOT NULL CHECK (price_paise >= 0),
  prep_minutes  INT NOT NULL DEFAULT 15,
  rating        NUMERIC(2,1) NOT NULL DEFAULT 0,
  available     BOOLEAN NOT NULL DEFAULT true
);
CREATE INDEX IF NOT EXISTS idx_menu_restaurant ON menu_items (restaurant_id);

CREATE TABLE IF NOT EXISTS carts (
  id            SERIAL PRIMARY KEY,
  user_id       INT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id TEXT REFERENCES restaurants(id),  -- single-restaurant cart rule
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS cart_items (
  id           SERIAL PRIMARY KEY,
  cart_id      INT NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  quantity     INT NOT NULL CHECK (quantity > 0),
  UNIQUE (cart_id, menu_item_id)
);

CREATE TABLE IF NOT EXISTS orders (
  id              SERIAL PRIMARY KEY,
  user_id         INT NOT NULL REFERENCES users(id),
  restaurant_id   TEXT NOT NULL REFERENCES restaurants(id),
  address         TEXT NOT NULL DEFAULT '',
  dest_lat        DOUBLE PRECISION,
  dest_lng        DOUBLE PRECISION,
  subtotal_paise  INT NOT NULL,
  tax_paise       INT NOT NULL,
  delivery_paise  INT NOT NULL,
  total_paise     INT NOT NULL,
  prep_minutes    INT NOT NULL,          -- max prep across items, for ETA
  eta_minutes     INT NOT NULL,          -- prep + travel, computed at placement
  placed_at       TIMESTAMPTZ NOT NULL DEFAULT now()
  -- No status column: status is derived from elapsed time (order simulator),
  -- see lib/orderStatus.ts. One source of truth, no cron/background job.
);
CREATE INDEX IF NOT EXISTS idx_orders_user ON orders (user_id);

CREATE TABLE IF NOT EXISTS order_items (
  id           SERIAL PRIMARY KEY,
  order_id     INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  menu_item_id TEXT NOT NULL REFERENCES menu_items(id),
  name         TEXT NOT NULL,            -- snapshot at order time
  unit_price_paise INT NOT NULL,         -- snapshot of DB price at order time
  quantity     INT NOT NULL CHECK (quantity > 0)
);
