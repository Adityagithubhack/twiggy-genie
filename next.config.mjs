/** @type {import('next').NextConfig} */
const nextConfig = {
  // The brief requires exact Commerce API paths (GET /restaurants, POST /cart/items, ...).
  // The handlers live under app/api/* (Next.js convention); these rewrites expose the
  // exact brief paths at the root as well, so both /restaurants and /api/restaurants work.
  async rewrites() {
    return [
      { source: "/restaurants", destination: "/api/restaurants" },
      { source: "/restaurants/:id/menu", destination: "/api/restaurants/:id/menu" },
      { source: "/cart", destination: "/api/cart" },
      { source: "/cart/items", destination: "/api/cart/items" },
      { source: "/cart/items/:id", destination: "/api/cart/items/:id" },
      { source: "/orders", destination: "/api/orders" },
      { source: "/orders/:id", destination: "/api/orders/:id" },
      { source: "/orders/:id/reorder", destination: "/api/orders/:id/reorder" },
      { source: "/offers", destination: "/api/offers" },
      { source: "/dishes", destination: "/api/dishes" },
      { source: "/auth/login", destination: "/api/auth/login" },
      // MCP server: brief wants a public remote endpoint; expose it at /mcp.
      { source: "/mcp", destination: "/api/mcp" },
    ];
  },
};

export default nextConfig;
