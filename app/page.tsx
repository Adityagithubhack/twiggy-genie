"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Genie web app: streaming chat + visible tool activity + live cart panel.
 * Tool calls are shown as friendly status steps ("Searching restaurants in
 * Delhi…", "Added to cart") — never raw function names or JSON — while still
 * making the agent's work visible, as the brief requires.
 * Talks to POST /api/chat (NDJSON event stream) and the cart endpoints.
 */

interface Step { icon: string; label: string; state: "running" | "done" | "error"; tool: string }
interface Msg { role: "user" | "assistant"; text: string; steps?: Step[] }
interface ChatOption {
  n: number; menu_item_id: string; name: string; restaurant_id: string;
  restaurant_name: string; city?: string; price: number; quantity: number;
}
interface CartItem {
  cart_item_id: number; id: string; name: string; quantity: number;
  line_total: number; price: number; veg_type: string; spice_level?: number;
}
interface Cart {
  restaurant: { name: string; city: string } | null;
  items: CartItem[];
  subtotal: number; tax: number; delivery_fee: number; total: number; item_count: number;
  discount?: number; savings?: number;
  coupon?: { code: string; title: string; applied: boolean; reason?: string } | null;
}
interface Order {
  order_id: number; status: string; status_step: number; total: number;
  eta_remaining_minutes: number; restaurant: { name: string };
  items?: { id: string; name: string; quantity: number; line_total: number }[];
  subtotal?: number; tax?: number; delivery_fee?: number; discount?: number;
}
interface Restaurant {
  id: string; name: string; city: string; cuisine: string; rating: number;
  is_open: boolean; price_band: number; veg_share?: number;
  nonveg_share?: number; egg_share?: number; diet_label?: string;
  offer?: { code: string; title: string };
}
interface DishResult extends MenuDish {
  bestseller?: boolean; jain_friendly?: boolean;
  restaurant: { id: string; name: string; city: string; cuisine: string; rating: number;
    offer?: { code: string; title: string } };
}
interface MenuDish {
  id: string; name: string; category: string; veg_type: string; price: number;
  rating: number; spice_level: number; available: boolean; prep_minutes: number;
  jain_friendly?: boolean; allergens?: string[];
}
interface PastOrder {
  order_id: number; items_summary: string; total: number; status: string;
  placed_at: string; restaurant: { name: string; city: string } | null;
}
interface Offer { code: string; title: string; description: string }
const CUISINE_EMOJI: Record<string, string> = {
  "South Indian": "🥘", Biryani: "🍗", "North Indian": "🍛", Chinese: "🥡",
  Italian: "🍕", Continental: "🍝", Mexican: "🌮", Thai: "🍜",
  Desserts: "🍮", Street: "🌯", Healthy: "🥗", Mughlai: "🍖",
};

const SUGGESTED = [
  "🌶️ Spicy veg South Indian in Bengaluru under 400, no peanuts",
  "🍗 Chicken biryani for two in Delhi",
  "🥗 Light jain lunch in Mumbai",
  "🍮 Dessert under 150 in Pune",
  "🧺 Show my cart",
  "🛵 Track my order",
];
const CITY_CHIPS = ["Bengaluru", "Mumbai", "Delhi", "Hyderabad", "Chennai", "Pune"];
const CUISINES = ["All", "Biryani", "North Indian", "South Indian", "Chinese", "Italian", "Mughlai", "Street", "Healthy", "Desserts"];
const DIETS = [
  { key: "all", label: "🍽️ All" }, { key: "veg", label: "🟢 Veg" },
  { key: "nonveg", label: "🔴 Non-veg" }, { key: "egg", label: "🟠 Egg" },
] as const;
type Diet = typeof DIETS[number]["key"];
const ORDER_STEPS = ["Placed", "Confirmed", "Preparing", "On the way", "Delivered"];
const FREE_DELIVERY_AT = 499;

/** Friendly label for a tool call starting (args are only used for human context). */
function stepStart(name: string, args: Record<string, unknown>): { icon: string; label: string } {
  const city = typeof args.city === "string" && args.city ? ` in ${args.city}` : "";
  const query = typeof args.query === "string" && args.query ? ` for “${args.query}”` : "";
  switch (name) {
    case "search_restaurants": return { icon: "🔍", label: `Searching restaurants${city}${query}…` };
    case "get_menu": return { icon: "🍽️", label: "Checking the menu…" };
    case "add_to_cart": return { icon: "🛒", label: "Adding to your cart…" };
    case "view_cart": return { icon: "🧺", label: "Checking your cart…" };
    case "place_order": return { icon: "🧾", label: "Placing your order…" };
    case "track_order": return { icon: "🛵", label: "Tracking your order…" };
    default: return { icon: "✨", label: "Working on it…" };
  }
}

/** Friendly label for a finished tool call, derived from the server summary. */
function stepDone(name: string, ok: boolean, summary: string): { icon: string; label: string } {
  if (!ok) {
    if (/add not requested/i.test(summary)) return { icon: "⏸️", label: "Waiting for you to pick from the list" };
    if (/confirmation/i.test(summary)) return { icon: "⏸️", label: "Waiting for your confirmation before ordering" };
    return { icon: "⚠️", label: "That step hit a snag — trying another way" };
  }
  const num = (re: RegExp) => summary.match(re)?.[1];
  switch (name) {
    case "search_restaurants": {
      const n = num(/^(\d+) restaurants/);
      return n === "0"
        ? { icon: "🔍", label: "No exact match — widening the search" }
        : { icon: "✅", label: `Found ${n ?? "some"} restaurants` };
    }
    case "get_menu": return { icon: "✅", label: `Menu ready · ${num(/^(\d+) dishes/) ?? "—"} dishes` };
    case "add_to_cart": return { icon: "✅", label: `Added to cart · total ₹${num(/total Rs\.([\d.]+)/) ?? "—"}` };
    case "view_cart": return { icon: "✅", label: `Cart checked · ${num(/cart: (\d+)/) ?? "0"} item(s), ₹${num(/total Rs\.([\d.]+)/) ?? "0"}` };
    case "place_order": return { icon: "🎉", label: `Order placed · ₹${num(/total Rs\.([\d.]+)/) ?? "—"}, ETA ${num(/ETA (\d+)/) ?? "—"} min` };
    case "track_order": return { icon: "✅", label: `Order is ${num(/: ([a-z_]+),/)?.replaceAll("_", " ") ?? "on its way"}` };
    default: return { icon: "✅", label: "Done" };
  }
}

/** Professional status: collapse the agent's many menu/search checks
 *  into at most one line each ("Checked menus · 12 restaurants"),
 *  never a wall of identical "Menu ready" chips. */
function dedupeSteps(steps: Step[]): Step[] {
  const out: Step[] = [];
  let menus = 0;
  let searches = 0;
  for (const step of steps) {
    if (step.tool === "get_menu") {
      menus++;
      const existing = out.find((x) => x.tool === "get_menu");
      const label = step.state === "running"
        ? "Checking menus…"
        : `Checked menus · ${menus} restaurant${menus > 1 ? "s" : ""}`;
      if (existing) { existing.label = label; existing.state = step.state; existing.icon = step.icon; }
      else out.push({ ...step, label });
      continue;
    }
    if (step.tool === "search_restaurants") {
      searches++;
      const existing = out.find((x) => x.tool === "search_restaurants");
      if (existing && searches > 1) {
        if (step.state !== "running") { existing.label = step.label; existing.state = step.state; existing.icon = step.icon; }
        continue;
      }
    }
    if (step.tool === "view_cart" && out.some((x) => x.tool === "view_cart")) continue;
    if (out.length && out[out.length - 1].label === step.label) continue;
    out.push({ ...step });
  }
  return out;
}

/** Minimal safe markdown: **bold** only, everything else is plain React text. */
function renderText(text: string) {
  return text.split("\n").map((line, li) => (
    <span key={li}>
      {line.split(/(\*\*[^*]+\*\*)/g).map((part, pi) =>
        part.startsWith("**") && part.endsWith("**")
          ? <strong key={pi}>{part.slice(2, -2)}</strong>
          : <span key={pi}>{part}</span>)}
      {li < text.split("\n").length - 1 && <br />}
    </span>
  ));
}

/** GET JSON with a hard timeout and one retry — a slow cold start must
 *  never leave Explore/Search spinning or silently empty. */
async function fetchJson(url: string): Promise<Record<string, unknown>> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch(url, { signal: controller.signal });
      if (!res.ok) throw new Error(`Request failed (${res.status})`);
      return await res.json();
    } catch (err) {
      lastError = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 450));
    } finally { clearTimeout(timer); }
  }
  throw lastError instanceof Error ? lastError : new Error("Network error");
}

export default function Home() {
  const [token, setToken] = useState<string | null>(null);
  const [userName, setUserName] = useState("");
  const [email, setEmail] = useState("demo@twiggy.dev");
  const [password, setPassword] = useState("demo1234");
  const [loginError, setLoginError] = useState("");
  const [messages, setMessages] = useState<Msg[]>([
    { role: "assistant", text: "Hi, I'm Genie 🧞 Tell me a craving — dish, city (or 'near me'), budget, veg/non-veg — and I'll show a numbered list of matching dishes. Say 'add number 2' to add one; I never add or order by myself." },
  ]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [cartBusy, setCartBusy] = useState(false);
  const [cart, setCart] = useState<Cart | null>(null);
  const [lastOptions, setLastOptions] = useState<ChatOption[]>([]);
  // Conversation memory (city, diet, budget, spice, allergens, qty):
  // server computes it, client echoes it back so it is never lost
  // between turns or serverless instances.
  const [chatMemory, setChatMemory] = useState<Record<string, unknown>>({});
  const [order, setOrder] = useState<Order | null>(null);
  const [dbDown, setDbDown] = useState(false);
  const [restaurants, setRestaurants] = useState<Restaurant[]>([]);
  const [exploreCity, setExploreCity] = useState("All");
  const [diet, setDiet] = useState<Diet>("all");
  const [exploreQuery, setExploreQuery] = useState("");
  const [cuisine, setCuisine] = useState("All");
  const [minRating, setMinRating] = useState("0");
  const [priceBand, setPriceBand] = useState("0");
  const [pageState, setPageState] = useState({ key: "", page: 1 });
  const [exploreHasNext, setExploreHasNext] = useState(false);
  const [exploreLoading, setExploreLoading] = useState(true);
  const [favs, setFavs] = useState<string[]>([]);
  const [showFavs, setShowFavs] = useState(false);
  const [exploreTab, setExploreTab] = useState<"restaurants" | "dishes">("restaurants");
  const [exploreError, setExploreError] = useState("");
  const [dishError, setDishError] = useState("");
  const [retryNonce, setRetryNonce] = useState(0);
  const [dishMaxPrice, setDishMaxPrice] = useState("0");
  const [dishResults, setDishResults] = useState<DishResult[]>([]);
  const [dishLoading, setDishLoading] = useState(false);
  const [address, setAddress] = useState("");
  const [payment, setPayment] = useState("UPI");
  const [exploreSort, setExploreSort] = useState("rating");
  const [menuFor, setMenuFor] = useState<Restaurant | null>(null);
  const [menuItems, setMenuItems] = useState<MenuDish[]>([]);
  const [menuDiet, setMenuDiet] = useState<Diet>("all");
  const [menuJain, setMenuJain] = useState(false);
  const [menuCategory, setMenuCategory] = useState("All");
  const [menuMaxPrice, setMenuMaxPrice] = useState("0");
  const [menuSort, setMenuSort] = useState("rating");
  const [menuQuery, setMenuQuery] = useState("");
  const [offers, setOffers] = useState<Offer[]>([]);
  const [coupon, setCoupon] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [pastOrders, setPastOrders] = useState<PastOrder[]>([]);
  const [notice, setNotice] = useState("");
  const logRef = useRef<HTMLDivElement>(null);

  useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: "smooth" }); }, [messages]);

  // Toasts always clear themselves (and can be tapped away) — never stuck.
  useEffect(() => {
    if (!notice) return;
    const t = setTimeout(() => setNotice(""), 3600);
    return () => clearTimeout(t);
  }, [notice]);

  const refreshCart = useCallback(async (tok: string, code = appliedCoupon) => {
    const qs = code ? `?coupon=${encodeURIComponent(code)}` : "";
    const res = await fetch(`/cart${qs}`, { headers: { authorization: `Bearer ${tok}` } });
    if (res.ok) { setCart(await res.json()); setDbDown(false); }
    else if (res.status === 503) setDbDown(true);
  }, [appliedCoupon]);

  const refreshPastOrders = useCallback(async (tok: string) => {
    const res = await fetch("/orders?limit=5", { headers: { authorization: `Bearer ${tok}` } });
    if (res.ok) setPastOrders((await res.json()).orders ?? []);
  }, []);

  // Explore: search + city + cuisine + diet (veg/non-veg/egg) + rating +
  // price band, paginated — real cards from the Commerce API.
  const exploreKey = [exploreCity, diet, exploreSort, exploreQuery, cuisine, minRating, priceBand].join("|");
  const explorePage = pageState.key === exploreKey ? pageState.page : 1;
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      setExploreLoading(true);
      const qs = new URLSearchParams({ open_only: "true", page_size: "12",
        sort: exploreSort, page: String(explorePage) });
      if (exploreCity !== "All") qs.set("city", exploreCity);
      if (diet !== "all") qs.set("diet", diet);
      if (exploreQuery.trim()) qs.set("query", exploreQuery.trim());
      if (cuisine !== "All") qs.set("cuisine", cuisine);
      if (minRating !== "0") qs.set("min_rating", minRating);
      if (priceBand !== "0") qs.set("price_band", priceBand);
      try {
        const d = await fetchJson(`/restaurants?${qs}`);
        if (cancelled) return;
        const list = (d.restaurants ?? []) as Restaurant[];
        setRestaurants((prev) => explorePage === 1 ? list : [...prev, ...list]);
        setExploreHasNext(!!d.has_next);
        setExploreError("");
      } catch {
        if (!cancelled) setExploreError("Restaurants could not load. Check your connection and try again.");
      } finally { if (!cancelled) setExploreLoading(false); }
    }, exploreQuery ? 350 : 0);
    return () => { cancelled = true; clearTimeout(t); };
  }, [exploreCity, diet, exploreSort, exploreQuery, cuisine, minRating, priceBand, explorePage, retryNonce]);

  // Dish search shares the same search box, city and diet as restaurants.
  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(async () => {
      setDishLoading(true);
      const qs = new URLSearchParams({ page_size: "12", sort: "rating" });
      if (exploreQuery.trim()) qs.set("query", exploreQuery.trim());
      if (diet !== "all") qs.set("veg_type", diet);
      if (dishMaxPrice !== "0") qs.set("max_price", dishMaxPrice);
      if (exploreCity !== "All") qs.set("city", exploreCity);
      try {
        const d = await fetchJson(`/dishes?${qs}`);
        if (cancelled) return;
        setDishResults((d.dishes ?? []) as DishResult[]);
        setDishError("");
      } catch {
        if (!cancelled) setDishError("Dishes could not load. Check your connection and try again.");
      } finally { if (!cancelled) setDishLoading(false); }
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [exploreQuery, diet, dishMaxPrice, exploreCity, retryNonce]);

  useEffect(() => {
    // One-time hydration from localStorage (unavailable during SSR).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    try { setFavs(JSON.parse(localStorage.getItem("twiggy_favs") ?? "[]")); } catch { /* ignore */ }
  }, []);
  function toggleFav(id: string) {
    setFavs((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      localStorage.setItem("twiggy_favs", JSON.stringify(next));
      return next;
    });
  }

  useEffect(() => {
    fetch("/offers").then((r) => r.ok ? r.json() : null)
      .then((d) => { if (d) setOffers(d.offers ?? []); }).catch(() => {});
  }, []);

  // Restore a previous demo login so a refresh keeps the cart panel.
  useEffect(() => {
    const saved = localStorage.getItem("twiggy_token");
    const savedName = localStorage.getItem("twiggy_name");
    // One-time hydration from localStorage (unavailable during SSR).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (saved) { setToken(saved); setUserName(savedName ?? ""); refreshCart(saved); refreshPastOrders(saved); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const refreshOrder = useCallback(async (tok: string, id: number) => {
    const res = await fetch(`/orders/${id}`, { headers: { authorization: `Bearer ${tok}` } });
    if (res.ok) setOrder(await res.json());
  }, []);

  // Poll order status so the simulator progress is visible live.
  useEffect(() => {
    if (!token || !order || order.status === "delivered") return;
    const t = setInterval(() => refreshOrder(token, order.order_id), 5000);
    return () => clearInterval(t);
  }, [token, order, refreshOrder]);

  async function login(e: React.FormEvent) {
    e.preventDefault();
    setLoginError("");
    const res = await fetch("/auth/login", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLoginError(data?.error?.message ?? "Login failed.");
      if (res.status === 503) setDbDown(true);
      return;
    }
    setToken(data.token);
    setUserName(data.user.name);
    localStorage.setItem("twiggy_token", data.token);
    localStorage.setItem("twiggy_name", data.user.name);
    refreshCart(data.token);
    refreshPastOrders(data.token);
  }

  function logout() {
    setToken(null); setUserName(""); setCart(null); setOrder(null);
    setPastOrders([]); setAppliedCoupon(""); setCoupon("");
    localStorage.removeItem("twiggy_token");
    localStorage.removeItem("twiggy_name");
  }

  /** Cart mutations via the existing endpoints; each returns the fresh cart. */
  async function cartAction(fn: () => Promise<Response>) {
    if (!token || cartBusy) return;
    setCartBusy(true);
    try {
      const res = await fn();
      if (res.ok) setCart(await res.json());
      else await refreshCart(token);
    } catch { await refreshCart(token); }
    finally { setCartBusy(false); }
  }
  const auth = () => ({ authorization: `Bearer ${token}` });
  const removeItem = (item: CartItem) =>
    cartAction(() => fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() }));
  const clearCart = () => cartAction(async () => {
    let last: Response | null = null;
    for (const item of cart?.items ?? []) {
      last = await fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() });
    }
    return last ?? fetch("/cart", { headers: auth() });
  });
  const changeQty = (item: CartItem, delta: number) => cartAction(async () => {
    if (delta > 0) {
      return fetch("/cart/items", {
        method: "POST", headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ menu_item_id: item.id, quantity: 1 }),
      });
    }
    // No decrement endpoint: remove the line, re-add one fewer (same restaurant).
    const del = await fetch(`/cart/items/${item.cart_item_id}`, { method: "DELETE", headers: auth() });
    if (!del.ok || item.quantity <= 1) return del;
    return fetch("/cart/items", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ menu_item_id: item.id, quantity: item.quantity - 1 }),
    });
  });

  const fetchMenu = useCallback(async (r: Restaurant) => {
    const qs = new URLSearchParams({ sort: menuSort });
    if (menuDiet !== "all") qs.set("veg_type", menuDiet);
    if (menuJain) qs.set("jain", "true");
    if (menuMaxPrice !== "0") qs.set("max_price", menuMaxPrice);
    const res = await fetch(`/restaurants/${r.id}/menu?${qs}`);
    if (res.ok) setMenuItems((await res.json()).items ?? []);
  }, [menuDiet, menuSort, menuJain, menuMaxPrice]);
  function openMenu(r: Restaurant) {
    setMenuItems([]); setMenuQuery(""); setMenuCategory("All"); setMenuFor(r);
  }
  // Menu fetch is an external-system sync; setState lands after await.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (menuFor) fetchMenu(menuFor); }, [menuFor, fetchMenu]);

  async function addDish(dish: MenuDish | DishResult) {
    if (!token) { setNotice("Log in with a demo account first, then tap ADD 🧞"); return; }
    await cartAction(() => fetch("/cart/items", {
      method: "POST", headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ menu_item_id: dish.id, quantity: 1 }),
    }));
    setNotice(`✅ ${dish.name} added to your cart`);
  }

  async function applyCoupon(code: string) {
    const clean = code.trim().toUpperCase();
    if (!clean || !token) return;
    setAppliedCoupon(clean); setCoupon(clean);
    await refreshCart(token, clean);
  }

  /** Direct checkout when a coupon is applied (chat confirm has no coupon);
   *  the click itself is the explicit confirmation, same rule as chat. */
  async function placeOrderDirect() {
    if (!token || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/orders", {
        method: "POST", headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ coupon: appliedCoupon || undefined, address: address.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setNotice(`🎉 Order #${data.order_id} placed · ₹${data.total}`);
        setAppliedCoupon(""); setCoupon("");
        await refreshOrder(token, data.order_id);
        await refreshCart(token, "");
        refreshPastOrders(token);
      } else setNotice(data?.error?.message ?? "The order could not be placed. Please try again.");
    } finally { setBusy(false); }
  }

  async function reorderPast(id: number) {
    if (!token) return;
    const res = await fetch(`/orders/${id}/reorder`, { method: "POST", headers: auth() });
    const data = await res.json().catch(() => ({}));
    if (res.ok) { setCart(data); setNotice(`🔁 Order #${id} is back in your cart — confirm to place it`); }
    else setNotice(data?.error?.message ?? "The reorder could not be completed.");
  }

  function patchLast(fn: (m: Msg) => Msg) {
    setMessages((m) => { const copy = [...m]; copy[copy.length - 1] = fn(copy[copy.length - 1]); return copy; });
  }

  async function send(raw: string) {
    const message = (SUGGESTED.includes(raw) ? raw.replace(/^\S+\s+/, "") : raw).trim(); // strip prompt emoji
    if (!message || busy) return;
    if (!token) {
      setMessages((m) => [...m, { role: "user", text: message },
        { role: "assistant", text: "Log in first with a demo account so I know whose cart to fill." }]);
      return;
    }
    setBusy(true);
    setInput("");
    const history = messages.slice(-20).map(({ role, text }) => ({ role, text }));
    setMessages((m) => [...m, { role: "user", text: message }, { role: "assistant", text: "", steps: [] }]);

    let sawEvent = false;
    const attemptSend = async (): Promise<Response> => fetch("/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ message, history, last_order_id: order?.order_id ?? null, last_options: lastOptions, conversation_memory: chatMemory }),
    });
    try {
      let res: Response;
      try {
        res = await attemptSend();
      } catch {
        // One quiet retry: a cold start / dropped connection must not
        // surface as a dead "network hiccup" bubble.
        await new Promise((r) => setTimeout(r, 600));
        res = await attemptSend();
      }
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let gotText = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const event = JSON.parse(line);
          sawEvent = true;
          if (event.type === "text") {
            gotText = true;
            patchLast((m) => ({ ...m, text: m.text + event.delta }));
          } else if (event.type === "tool_call") {
            const s = stepStart(event.name, event.args ?? {});
            patchLast((m) => ({ ...m, steps: [...(m.steps ?? []), { ...s, state: "running", tool: event.name }] }));
          } else if (event.type === "tool_result") {
            const s = stepDone(event.name, event.ok, event.summary ?? "");
            patchLast((m) => {
              const steps = [...(m.steps ?? [])];
              const i = steps.map((x) => x.tool).lastIndexOf(event.name);
              const doneStep: Step = { ...s, state: event.ok ? "done" : "error", tool: event.name };
              if (i >= 0 && steps[i].state === "running") steps[i] = doneStep; else steps.push(doneStep);
              return { ...m, steps };
            });
          } else if (event.type === "options") {
            setLastOptions(event.options ?? []);
          } else if (event.type === "memory") {
            setChatMemory(event.memory ?? {});
          } else if (event.type === "order") {
            refreshOrder(token, event.order_id);
          } else if (event.type === "error") {
            gotText = true;
            patchLast((m) => ({ ...m, text: event.message }));
          }
        }
      }
      // Stream ended with steps but no reply (slow turn cut off): never
      // leave an empty bubble — say so and invite a retry.
      if (!gotText) {
        patchLast((m) => ({ ...m, text: m.text || "That took longer than it should — please send it once more and I will pick it up right away." }));
      }
    } catch {
      patchLast((m) => ({ ...m, text: m.text ||
        (sawEvent
          ? "The connection dropped mid-reply — please send that once more."
          : "I could not reach the kitchen just now — please send that once more.") }));
    } finally {
      setBusy(false);
      refreshCart(token);
      refreshPastOrders(token);
    }
  }

  // Starter suggestions only before the first user message; once the user has
  // typed their own dish they just clutter the chat. When Genie asks for the
  // city (near-me), show city chips instead so answering is one tap.
  const visibleDishes = dishResults;
  const started = messages.some((m) => m.role === "user");
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const awaitingCity = started && !busy &&
    /which city|what city|city would you like|which city or area/i.test(lastAssistant?.text ?? "");
  const toFreeDelivery = cart ? Math.max(0, FREE_DELIVERY_AT - cart.subtotal) : FREE_DELIVERY_AT;

  return (
    <main className="shell">
      <nav className="topbar" aria-label="Main">
        <a className="logo" href="#top">Twiggy <span>Genie</span></a>
        <div className="topnav">
          <a href="#genie">Genie chat</a>
          <a href="#offers">Offers</a>
          <a href="#explore">Explore</a>
          <a className="cart-pill" href="#cart">
            Cart{cart?.item_count ? ` · ${cart.item_count}` : ""}
          </a>
        </div>
      </nav>

      <header className="hero" id="top">
        <div className="hero-text">
          <h1>Order food by <span>asking</span>.</h1>
          <p>Tell Genie a craving — it shows a numbered list, you pick by number, and it orders only after you confirm. The same tools work from any AI assistant, over MCP.</p>
          <div className="hero-chips">
            <span>120 restaurants</span><span>3,000 dishes</span><span>6 cities</span><span>MCP-ready</span>
          </div>
        </div>
        {userName && (
          <div className="hero-user">
            <span className="badge">👋 {userName}</span>
            <button className="ghost" onClick={logout}>Log out</button>
          </div>
        )}
      </header>

      <section className="how-wrap" aria-label="How Twiggy Genie works">
        <div className="section-head">
          <div>
            <h2>How it works</h2>
            <p>List first, add on your word, order only after you confirm.</p>
          </div>
        </div>
        <div className="how">
          <div><strong>1 · Say a craving</strong><span>Dish + city, or “near me” — Genie shows a numbered list and never adds anything by itself.</span></div>
          <div><strong>2 · Pick by number</strong><span>“Add number 2” — then adjust quantity, remove items or clear the cart from the cart panel.</span></div>
          <div><strong>3 · Confirm, then track</strong><span>The order is placed only on your confirmation, with a live placed → delivered tracker.</span></div>
          <div><strong>4 · Or use MCP</strong><span><code>POST /mcp</code> — the same tools from Claude, ChatGPT or Cursor (setup in the README).</span></div>
        </div>
      </section>

      {dbDown && (
        <div className="card warn">
          <strong>Database not configured yet.</strong>
          <p className="muted">Set <code>DATABASE_URL</code> (Neon Postgres) and run <code>npm run seed</code> — see README. The UI still renders; ordering needs the DB.</p>
        </div>
      )}


      <section className="offers-strip" id="offers" aria-label="Offers for you">
        <div className="section-head">
          <div>
            <h2>Offers for you</h2>
            <p>Tap an offer to apply it to your cart.</p>
          </div>
        </div>
        <div className="offer-banner-row">
          {offers.map((o) => (
            <button key={o.code} className="offer-banner"
              onClick={() => token && cart?.item_count
                ? applyCoupon(o.code)
                : setNotice(`🎟️ ${o.code} — add something to your cart first, then apply this code`)}>
              <strong>{o.title}</strong><span>{o.description}</span><span className="offer-code">{o.code}</span>
            </button>
          ))}
        </div>
      </section>

      <section className="explore" id="explore" aria-label="Explore food">
        <div className="section-head">
          <div>
            <h2>Explore food</h2>
            <p>One search for restaurants and dishes — same city and diet filters for both.</p>
          </div>
          <div className="segmented explore-tabs" role="tablist" aria-label="Explore view">
            <button role="tab" aria-selected={exploreTab === "restaurants"}
              className={exploreTab === "restaurants" ? "on" : ""}
              onClick={() => setExploreTab("restaurants")}>Restaurants</button>
            <button role="tab" aria-selected={exploreTab === "dishes"}
              className={exploreTab === "dishes" ? "on" : ""}
              onClick={() => setExploreTab("dishes")}>Dishes</button>
          </div>
        </div>
        <div className="filter-card">
          <div className="search-row">
            <input value={exploreQuery} onChange={(e) => setExploreQuery(e.target.value)}
              placeholder={exploreTab === "restaurants" ? "Search restaurant, cuisine or dish…" : "Search biryani, dosa, chicken…"}
              aria-label={exploreTab === "restaurants" ? "Search restaurants" : "Search dishes"} />
            {exploreTab === "restaurants" ? (<>
            <select value={exploreSort} onChange={(e) => setExploreSort(e.target.value)}
              aria-label="Sort restaurants">
              <option value="rating">Top rated</option>
              <option value="price_low">Price: low to high</option>
              <option value="price_high">Price: high to low</option>
            </select>
            <select value={minRating} onChange={(e) => setMinRating(e.target.value)} aria-label="Minimum rating">
              <option value="0">Any rating</option><option value="4">★ 4.0+</option>
              <option value="4.3">★ 4.3+</option><option value="4.5">★ 4.5+</option>
            </select>
            <select value={priceBand} onChange={(e) => setPriceBand(e.target.value)} aria-label="Price band">
              <option value="0">Any price</option><option value="1">₹ budget</option>
              <option value="2">₹₹ mid</option><option value="3">₹₹₹ premium</option>
            </select>
            </>) : (
            <select value={dishMaxPrice} onChange={(e) => setDishMaxPrice(e.target.value)}
              aria-label="Maximum dish price">
              <option value="0">Any price</option><option value="199">Under ₹199</option>
              <option value="299">Under ₹299</option><option value="499">Under ₹499</option>
            </select>
            )}
          </div>
          <div className="filter-row">
            <span className="filter-label">Diet</span>
            <div className="segmented" role="group" aria-label="Diet filter">
              {DIETS.map((d) => (
                <button key={d.key} className={diet === d.key ? "on" : ""}
                  aria-pressed={diet === d.key} onClick={() => setDiet(d.key)}>{d.label}</button>
              ))}
            </div>
            {exploreTab === "restaurants" && (
            <button className={`chip ${showFavs ? "on" : ""}`} aria-pressed={showFavs}
              onClick={() => setShowFavs((v) => !v)}>❤️ Favourites{favs.length ? ` (${favs.length})` : ""}</button>
            )}
          </div>
          <div className="filter-row">
            <span className="filter-label">City</span>
            <div className="chip-scroll" aria-label="Filter by city">
              {["All", ...CITY_CHIPS].map((c) => (
                <button key={c} className={exploreCity === c ? "chip-on" : ""}
                  onClick={() => setExploreCity(c)}>{c}</button>
              ))}
            </div>
          </div>
          {exploreTab === "restaurants" && (
          <div className="filter-row">
            <span className="filter-label">Cuisine</span>
            <div className="chip-scroll" aria-label="Filter by cuisine">
              {CUISINES.map((c) => (
                <button key={c} className={cuisine === c ? "chip-on" : ""}
                  onClick={() => setCuisine(c)}>{CUISINE_EMOJI[c] ?? "🍽️"} {c}</button>
              ))}
            </div>
          </div>
          )}
        </div>

        {exploreTab === "restaurants" ? (<>
        {exploreError && (
          <div className="load-error" role="alert"><span>{exploreError}</span>
            <button onClick={() => setRetryNonce((n) => n + 1)}>Retry</button></div>
        )}
        {exploreLoading && restaurants.length > 0 && <p className="muted loading-line">Updating restaurants…</p>}
        <div className="rest-grid">
          {(showFavs ? restaurants.filter((r) => favs.includes(r.id)) : restaurants).map((r) => (
            <div key={r.id} className="rest-card" role="button" tabIndex={0}
              onClick={() => openMenu(r)}
              onKeyDown={(e) => { if (e.key === "Enter") openMenu(r); }}>
              <span className="rest-band">
                {CUISINE_EMOJI[r.cuisine] ?? "🍽️"}
                {r.offer && <span className="offer-pill">{r.offer.title}</span>}
                <button className={`fav-btn ${favs.includes(r.id) ? "on" : ""}`}
                  aria-label={favs.includes(r.id) ? `Remove ${r.name} from favourites` : `Save ${r.name} to favourites`}
                  onClick={(e) => { e.stopPropagation(); toggleFav(r.id); }}>
                  {favs.includes(r.id) ? "❤️" : "🤍"}
                </button>
              </span>
              <span className="rest-body">
              <span className="rest-name">{r.name}</span>
              <span className="rest-meta">
                <span className="rating">★ {r.rating.toFixed(1)}</span>
                {" "}{r.cuisine} · {r.city}
              </span>
              <span className="rest-meta">
                {"₹".repeat(r.price_band)}
                {r.diet_label && <> · {r.diet_label}</>}
              </span>
              <span className="diet-bar" aria-label={`Menu mix: ${r.veg_share ?? 0}% veg, ${r.nonveg_share ?? 0}% non-veg, ${r.egg_share ?? 0}% egg`}>
                <i className="veg" style={{ width: `${r.veg_share ?? 0}%` }} />
                <i className="nonveg" style={{ width: `${r.nonveg_share ?? 0}%` }} />
                <i className="egg" style={{ width: `${r.egg_share ?? 0}%` }} />
              </span>
              <span className="rest-meta">🟢 {r.veg_share ?? 0}% veg · 🔴 {r.nonveg_share ?? 0}% non-veg{(r.egg_share ?? 0) > 0 && <> · 🟠 {r.egg_share}% egg</>}</span>
              </span>
            </div>
          ))}
          {exploreLoading && restaurants.length === 0 &&
            [1, 2, 3, 4].map((i) => <div key={i} className="rest-card skeleton" aria-hidden="true" />)}
          {!exploreLoading && !exploreError && restaurants.length === 0 &&
            <p className="empty-state">No restaurants match — try relaxing a filter.</p>}
          {!exploreLoading && showFavs && restaurants.length > 0 &&
            restaurants.every((r) => !favs.includes(r.id)) &&
            <p className="empty-state">No favourites in this list yet — tap 🤍 on a card to save one.</p>}
        </div>
        {exploreHasNext && !showFavs && (
          <button className="load-more" disabled={exploreLoading}
            onClick={() => setPageState({ key: exploreKey, page: explorePage + 1 })}>
            {exploreLoading ? "Loading…" : "Load more restaurants ↓"}
          </button>
        )}
        </>) : (<>
        {dishError && (
          <div className="load-error" role="alert"><span>{dishError}</span>
            <button onClick={() => setRetryNonce((n) => n + 1)}>Retry</button></div>
        )}
        {dishLoading && visibleDishes.length > 0 && <p className="muted loading-line">Updating dishes…</p>}
        {dishLoading && visibleDishes.length === 0 && (
          <div className="dish-grid" aria-label="Loading dishes">
            {[1, 2, 3, 4].map((i) => <div key={i} className="dish-card skeleton" aria-hidden="true" />)}
          </div>
        )}
        {!dishLoading && !dishError && visibleDishes.length === 0 &&
          <p className="empty-state">No dishes found — try another name or filter.</p>}
        <div className="dish-grid">
          {visibleDishes.map((d) => (
            <div className="dish-card" key={d.id}>
              <div className="dish-card-head">
                <span className={`veg-dot ${d.veg_type}`} title={d.veg_type} />
                {d.bestseller && <span className="bestseller">⭐ Bestseller</span>}
                <span className="rating">★ {d.rating.toFixed(1)}</span>
              </div>
              <strong>{d.name}</strong>
              <span className="muted">{d.restaurant.name} · {d.restaurant.cuisine}, {d.restaurant.city}</span>
              <span className="muted">
                {d.veg_type === "veg" ? "🟢 Veg" : d.veg_type === "nonveg" ? "🔴 Non-veg" : "🟠 Egg"}
                {d.spice_level > 0 && <> · {"🌶️".repeat(Math.min(3, d.spice_level))}</>}
                {" "}· {d.prep_minutes} min
              </span>
              <div className="dish-card-foot">
                <span className="dish-price">₹{d.price}</span>
                <button className="add-btn" disabled={!d.available || cartBusy || busy}
                  onClick={() => addDish(d)}>{d.available ? "ADD +" : "Sold out"}</button>
              </div>
            </div>
          ))}
        </div>
        </>)}
      </section>

      {notice && (<div className="notice" role="status" onClick={() => setNotice("")}>
        <span>{notice}</span>
        <button className="notice-close" aria-label="Dismiss" onClick={() => setNotice("")}>×</button>
      </div>)}

      <div className="grid">
        <section className="card chat-card" id="genie">
          <div className="card-head">
            <h2>Genie chat</h2>
            <span className="live-dot" aria-label="live" />
          </div>
          <div className="chatlog" ref={logRef} aria-live="polite">
            {messages.map((m, i) => (
              <div key={i} className={`turn ${m.role}`}>
                {m.steps && m.steps.length > 0 && (
                  <ul className="steps-list" aria-label="What Genie is doing">
                    {dedupeSteps(m.steps).map((s, j) => (
                      <li key={j} className={`step ${s.state}`}>
                        <span className="step-icon">{s.state === "running" ? <span className="spinner" /> : s.icon}</span>
                        <span>{s.label}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {(m.text || (busy && i === messages.length - 1)) && (
                  <div className={`msg ${m.role}`}>
                    {m.text ? renderText(m.text) : <span className="typing"><i /><i /><i /></span>}
                  </div>
                )}
              </div>
            ))}
          </div>
          {!started && (
            <div className="prompts">
              {SUGGESTED.map((s) => (
                <button key={s} onClick={() => send(s)} disabled={busy}>{s}</button>
              ))}
            </div>
          )}
          {awaitingCity && (
            <div className="prompts" aria-label="Pick your city">
              {CITY_CHIPS.map((c) => (
                <button key={c} onClick={() => send(c)} disabled={busy}>📍 {c}</button>
              ))}
            </div>
          )}
          <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)}
              placeholder="Craving? e.g. spicy vegetarian food under 400…" aria-label="Message Genie" />
            <button type="submit" disabled={busy || !input.trim()} aria-label="Send">
              {busy ? "…" : "Send ➤"}
            </button>
          </form>
        </section>

        <aside className="side">
          {!token ? (
            <section className="card" id="cart">
              <h2>Demo login</h2>
              <form className="login" onSubmit={login}>
                <input value={email} onChange={(e) => setEmail(e.target.value)} aria-label="Email" />
                <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Password" />
                <button className="primary" type="submit">Log in &amp; start ordering</button>
                {loginError && <p className="error">{loginError}</p>}
                <div className="demo-switch" aria-label="Seeded demo accounts">
                  <button type="button" className={email === "demo@twiggy.dev" ? "on" : ""}
                    onClick={() => { setEmail("demo@twiggy.dev"); setPassword("demo1234"); }}>
                    demo@twiggy.dev · veg, Bengaluru
                  </button>
                  <button type="button" className={email === "priya@twiggy.dev" ? "on" : ""}
                    onClick={() => { setEmail("priya@twiggy.dev"); setPassword("priya1234"); }}>
                    priya@twiggy.dev · non-veg, Delhi
                  </button>
                </div>
                <p className="muted">Seeded accounts: demo@twiggy.dev / demo1234 and priya@twiggy.dev / priya1234. The same token works for the API and MCP server.</p>
              </form>
            </section>
          ) : (
            <section className="card cart-card" id="cart">
              <div className="card-head">
                <h2>Your cart{cart?.restaurant ? <span className="cart-rest"> · {cart.restaurant.name}</span> : ""}</h2>
                {cart && cart.item_count > 0 && (
                  <button className="ghost danger" onClick={clearCart} disabled={cartBusy || busy}>Clear all</button>
                )}
              </div>
              {!cart || cart.item_count === 0 ? (
                <div className="empty-cart">
                  <div className="empty-emoji">🍽️</div>
                  <p><strong>Your cart is empty</strong></p>
                  <p className="muted">Ask Genie for something tasty — name a dish and city, then pick a number from the list.</p>
                </div>
              ) : (
                <>
                  {cart.items.map((i) => (
                    <div className="cartline" key={i.cart_item_id}>
                      <span className={`veg-dot ${i.veg_type}`} title={i.veg_type} />
                      <div className="cartline-main">
                        <span className="cartline-name">{i.name}</span>
                        <span className="muted">₹{i.price} each</span>
                      </div>
                      <div className="qty">
                        <button onClick={() => changeQty(i, -1)} disabled={cartBusy || busy} aria-label={`Remove one ${i.name}`}>−</button>
                        <span>{i.quantity}</span>
                        <button onClick={() => changeQty(i, 1)} disabled={cartBusy || busy} aria-label={`Add one ${i.name}`}>+</button>
                      </div>
                      <span className="cartline-total">₹{i.line_total}</span>
                      <button className="remove" onClick={() => removeItem(i)} disabled={cartBusy || busy}
                        aria-label={`Remove ${i.name} from cart`} title="Remove">×</button>
                    </div>
                  ))}
                  <div className="free-del">
                    {toFreeDelivery > 0
                      ? <>Add <strong>₹{toFreeDelivery.toFixed(0)}</strong> more for free delivery 🚚</>
                      : <>🎉 You unlocked <strong>free delivery</strong></>}
                    <div className="free-bar"><span style={{ width: `${Math.min(100, (cart.subtotal / FREE_DELIVERY_AT) * 100)}%` }} /></div>
                  </div>
                  <div className="offers">
                    <strong>Offers</strong>
                    <div className="offer-chips">
                      {offers.map((o) => (
                        <button key={o.code}
                          className={appliedCoupon === o.code ? "on" : ""}
                          onClick={() => applyCoupon(o.code)} disabled={busy || cartBusy}
                          title={o.description}>
                          {o.code} · {o.title}
                        </button>
                      ))}
                    </div>
                    <div className="coupon-row">
                      <input value={coupon} onChange={(e) => setCoupon(e.target.value.toUpperCase())}
                        placeholder="Coupon code" aria-label="Coupon code" />
                      <button onClick={() => applyCoupon(coupon)} disabled={busy || cartBusy || !coupon.trim()}>
                        Apply
                      </button>
                      {appliedCoupon && (
                        <button className="ghost danger" onClick={() => {
                          setAppliedCoupon(""); setCoupon(""); if (token) refreshCart(token, "");
                        }}>Remove</button>
                      )}
                    </div>
                    {cart.coupon && !cart.coupon.applied && cart.coupon.reason && (
                      <p className="muted">{cart.coupon.reason}</p>
                    )}
                    {(cart.savings ?? 0) > 0 && (
                      <p className="savings">🎉 You are saving ₹{cart.savings} on this order</p>
                    )}
                  </div>
                  <div className="totals">
                    <div className="row"><span>Subtotal</span><span>₹{cart.subtotal}</span></div>
                    {(cart.discount ?? 0) > 0 && (
                      <div className="row discount"><span>Coupon {cart.coupon?.code}</span>
                        <span>−₹{cart.discount}</span></div>
                    )}
                    <div className="row"><span>GST (5%)</span><span>₹{cart.tax}</span></div>
                    <div className="row"><span>Delivery</span><span>{cart.delivery_fee === 0 ? "Free 🎉" : `₹${cart.delivery_fee}`}</span></div>
                    <div className="row grand"><span>Total</span><span>₹{cart.total}</span></div>
                  </div>
                  <div className="checkout-box">
                    <label>📍 Delivery address
                      <input value={address} onChange={(e) => setAddress(e.target.value)}
                        placeholder="Home address (optional)" aria-label="Delivery address" />
                    </label>
                    <div className="segmented" role="group" aria-label="Payment method">
                      {["UPI", "Card", "Cash"].map((m) => (
                        <button key={m} className={payment === m ? "on" : ""}
                          aria-pressed={payment === m} onClick={() => setPayment(m)}>
                          {m === "UPI" ? "📱 UPI" : m === "Card" ? "💳 Card" : "💵 Cash"}
                        </button>
                      ))}
                    </div>
                    <p className="muted">Pay by {payment} on delivery — this demo does not charge you.</p>
                  </div>
                  <button className="primary big" disabled={busy || cartBusy}
                    onClick={() => appliedCoupon || address.trim() ? placeOrderDirect() : send("confirm")}>
                    ✅ Confirm &amp; place order · ₹{cart.total}
                  </button>
                  <p className="muted center">Genie never orders without your confirmation.</p>
                </>
              )}
            </section>
          )}

          {order && (
            <section className="card order-card">
              <h2>Order #{order.order_id} · {order.restaurant.name}</h2>
              <div className="tracker">
                {ORDER_STEPS.map((label, idx) => (
                  <div key={label} className={`track ${idx + 1 <= order.status_step ? "on" : ""}`}>
                    <span className="track-dot">{idx + 1 <= order.status_step ? "✓" : idx + 1}</span>
                    <span className="track-label">{label}</span>
                  </div>
                ))}
              </div>
              <div className="track-bar" aria-hidden="true">
                <span style={{ width: `${(order.status_step / ORDER_STEPS.length) * 100}%` }} />
              </div>
              <p className="order-meta">
                <strong>{order.status.replaceAll("_", " ")}</strong>
                {order.status !== "delivered"
                  ? <> · 🛵 rider on the way · ETA ~{order.eta_remaining_minutes} min</>
                  : <> · 🎉 Enjoy your meal!</>}
                {" "}· ₹{order.total}
                {(order.discount ?? 0) > 0 && <> · saved ₹{order.discount}</>}
              </p>
              {order.status !== "delivered" && (
                <div className="rider-card">
                  <span className="rider-avatar">🛵</span>
                  <div>
                    <strong>{["Ramesh", "Suresh", "Amit", "Vikash"][order.order_id % 4]} · your rider</strong>
                    <span className="muted">Order #{order.order_id} · ETA ~{order.eta_remaining_minutes} min · live tracking is on</span>
                  </div>
                  <button className="reorder-btn"
                    onClick={() => setNotice("📞 Rider calls are not available in this demo — your order status updates live here")}>
                    Call
                  </button>
                </div>
              )}
              {order.items && order.items.length > 0 && (
                <ul className="order-items">
                  {order.items.map((i) => (
                    <li key={i.id}><span>{i.quantity} × {i.name}</span><span>₹{i.line_total}</span></li>
                  ))}
                </ul>
              )}
              {order.status === "delivered" && (
                <button className="primary big" onClick={() => reorderPast(order.order_id)}>
                  🔁 Reorder same meal
                </button>
              )}
            </section>
          )}

          {token && pastOrders.length > 0 && (
            <section className="card past-card">
              <h2>Past orders</h2>
              {pastOrders.map((o) => (
                <div className="past-row" key={o.order_id}>
                  <div className="past-main">
                    <strong>{o.restaurant?.name ?? "Restaurant"}</strong>
                    <span className="muted">{o.items_summary}</span>
                    <span className="muted">₹{o.total} · {o.status.replaceAll("_", " ")}</span>
                  </div>
                  <button className="reorder-btn" onClick={() => reorderPast(o.order_id)}
                    disabled={busy || cartBusy}>🔁 Reorder</button>
                </div>
              ))}
            </section>
          )}
        </aside>
      </div>


      {menuFor && (
        <div className="modal-backdrop" onClick={() => setMenuFor(null)}>
          <div className="modal" role="dialog" aria-label={`Menu of ${menuFor.name}`}
            onClick={(e) => e.stopPropagation()}>
            <div className="card-head">
              <h2>{CUISINE_EMOJI[menuFor.cuisine] ?? "🍽️"} {menuFor.name}
                <span className="muted"> · {menuFor.cuisine}, {menuFor.city} · ★ {menuFor.rating.toFixed(1)}</span>
              </h2>
              <button className="remove" onClick={() => setMenuFor(null)} aria-label="Close menu">×</button>
            </div>
            {menuFor.offer && (
              <p className="savings">🎟️ {menuFor.offer.title} — apply code {menuFor.offer.code} in your cart</p>
            )}
            <div className="menu-filters">
              <div className="segmented" role="group" aria-label="Menu diet filter">
                {DIETS.map((d) => (
                  <button key={d.key} className={menuDiet === d.key ? "on" : ""}
                    aria-pressed={menuDiet === d.key} onClick={() => setMenuDiet(d.key)}>{d.label}</button>
                ))}
              </div>
              <button className={`chip ${menuJain ? "on" : ""}`} aria-pressed={menuJain}
                onClick={() => setMenuJain((v) => !v)}>Jain</button>
              <select value={menuSort} onChange={(e) => setMenuSort(e.target.value)}
                aria-label="Sort dishes">
                <option value="rating">Top rated</option>
                <option value="price_low">Price: low to high</option>
                <option value="price_high">Price: high to low</option>
              </select>
              <select value={menuMaxPrice} onChange={(e) => setMenuMaxPrice(e.target.value)}
                aria-label="Maximum price">
                <option value="0">Any price</option><option value="199">Under ₹199</option>
                <option value="299">Under ₹299</option><option value="499">Under ₹499</option>
              </select>
              <input value={menuQuery} onChange={(e) => setMenuQuery(e.target.value)}
                placeholder="Search dish…" aria-label="Search dish in menu" />
            </div>
            <div className="chip-scroll" aria-label="Menu categories" style={{ marginBottom: 8 }}>
              {["All", ...Array.from(new Set(menuItems.map((d) => d.category)))].map((c) => (
                <button key={c} className={menuCategory === c ? "chip-on" : ""}
                  onClick={() => setMenuCategory(c)}>{c}</button>
              ))}
            </div>
            <div className="menu-list">
              {menuItems
                .filter((d) => menuCategory === "All" || d.category === menuCategory)
                .filter((d) => d.name.toLowerCase().includes(menuQuery.trim().toLowerCase()))
                .map((d) => { const inCart = cart?.items.find((i) => i.id === d.id); return (
                <div className="dish-row" key={d.id}>
                  <span className={`veg-dot ${d.veg_type}`} title={d.veg_type} />
                  <div className="dish-main">
                    <strong>{d.name} {d.rating >= 4.5 && <span className="bestseller">⭐ Bestseller</span>}</strong>
                    <span className="muted">
                      {d.category} · {d.veg_type === "veg" ? "🟢 Veg" : d.veg_type === "nonveg" ? "🔴 Non-veg" : "🟠 Egg"}
                      {d.jain_friendly && <> · Jain</>} · ★ {d.rating.toFixed(1)}
                      {d.spice_level > 0 && <> · {"🌶️".repeat(Math.min(3, d.spice_level))}</>}
                      {" "}· {d.prep_minutes} min
                    </span>
                    <span className="dish-price">₹{d.price}</span>
                  </div>
                  {inCart ? (
                    <div className="qty">
                      <button onClick={() => changeQty(inCart, -1)} disabled={cartBusy || busy}
                        aria-label={`Remove one ${d.name}`}>−</button>
                      <span>{inCart.quantity}</span>
                      <button onClick={() => changeQty(inCart, 1)} disabled={cartBusy || busy}
                        aria-label={`Add one ${d.name}`}>+</button>
                    </div>
                  ) : (
                    <button className="add-btn" disabled={!d.available || cartBusy || busy}
                      onClick={() => addDish(d)}>
                      {d.available ? "ADD +" : "Sold out"}
                    </button>
                  )}
                </div>
              ); })}
              {menuItems.length === 0 && <p className="empty-state">No dishes in this filter — try another diet or price.</p>}
            </div>
          </div>
        </div>
      )}

      <footer>
        Commerce API: <code>GET /restaurants</code> · <code>GET /restaurants/:id/menu</code> ·{" "}
        <code>POST /cart/items</code> · <code>GET /cart</code> · <code>DELETE /cart/items/:id</code> ·{" "}
        <code>GET /dishes</code> · <code>GET /offers</code> · <code>POST /orders</code> · <code>GET /orders/:id</code> — MCP: <code>POST /mcp</code> (bearer auth).{" "}
        <a href="https://github.com/Adityagithubhack/twiggy-genie#readme">README</a> ·{" "}
        <a href="https://github.com/Adityagithubhack/twiggy-genie/blob/main/ARCHITECTURE.md">ARCHITECTURE</a>{" "}
        — MCP setup for Claude/ChatGPT/Cursor is in the README.
      </footer>
    </main>
  );
}
