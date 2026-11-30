import { describe, it, expect } from "vitest";
import { indexFile } from "../src/index.js";

const SQL = `-- Users table
CREATE TABLE IF NOT EXISTS public.users (
  id SERIAL PRIMARY KEY,
  email TEXT NOT NULL
);

CREATE OR REPLACE FUNCTION get_active_user(user_id INT)
RETURNS TABLE(id INT, email TEXT) AS $$
BEGIN
  RETURN QUERY SELECT u.id, u.email FROM users u WHERE u.id = user_id;
END;
$$ LANGUAGE plpgsql;

CREATE VIEW active_users AS
SELECT id, email FROM users WHERE deleted_at IS NULL;

-- name: fetch_user_orders
WITH recent_orders AS (
  SELECT id, user_id FROM orders WHERE created_at > NOW() - INTERVAL '7 days'
)
SELECT u.email, r.id
FROM users u
JOIN recent_orders r ON r.user_id = u.id;
`;

describe("indexSql", () => {
  it("indexes DDL tables, functions, views, named queries, and CTEs", async () => {
    const units = await indexFile({ path: "db/schema.sql", source: SQL, lang: "sql" });
    const byName = Object.fromEntries(units.map((u) => [u.qualifiedName, u]));

    expect(Object.keys(byName).sort()).toEqual([
      "active_users",
      "fetch_user_orders",
      "fetch_user_orders.recent_orders",
      "get_active_user",
      "users",
    ]);

    expect(byName["get_active_user"]!).toMatchObject({
      exported: true,
      params: ["user_id INT"],
      calls: ["users"],
    });
    expect(byName["active_users"]!.calls).toEqual(["users"]);
    expect(byName["fetch_user_orders.recent_orders"]!).toMatchObject({
      kind: "method",
      calls: ["orders"],
    });
    expect(byName["fetch_user_orders"]!.calls).toContain("users");
    expect(byName["fetch_user_orders"]!.calls).not.toContain("user_id");
  });

  it("parses routine parameters containing parentheses such as VARCHAR(255) and NUMERIC(10, 2)", async () => {
    const sql = `CREATE FUNCTION create_invoice(email VARCHAR(255), amount NUMERIC(10, 2))
RETURNS INT AS $$
BEGIN
  RETURN 1;
END;
$$ LANGUAGE plpgsql;`;
    const [fn] = await indexFile({ path: "db/fn.sql", source: sql, lang: "sql" });
    expect(fn).toMatchObject({
      name: "create_invoice",
      params: ["email VARCHAR(255)", "amount NUMERIC(10, 2)"],
      returnType: "INT",
    });
  });
});
