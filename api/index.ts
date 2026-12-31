import express from "express";
import { createClient, SupabaseClient } from "@supabase/supabase-js";
import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const RAW_SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_URL = RAW_SUPABASE_URL ? new URL(RAW_SUPABASE_URL).origin : undefined;
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;

let supabaseClient: SupabaseClient | null = null;

function getSupabaseClient(): SupabaseClient {
  if (supabaseClient) {
    return supabaseClient;
  }

  if (!SUPABASE_URL || !SUPABASE_KEY) {
    throw new Error("Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY environment variables.");
  }

  supabaseClient = createClient(SUPABASE_URL, SUPABASE_KEY);
  return supabaseClient;
}

// Seed default admin user if not present
async function seedAdmin() {
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return;
  }

  try {
    const supabase = getSupabaseClient();
    const { data: existingAdmin } = await supabase
      .from("users")
      .select("id")
      .eq("username", "admin")
      .maybeSingle();

    if (!existingAdmin) {
      await supabase.from("users").insert({ username: "admin", password: "admin123" });
    }
  } catch (err) {
    console.error("Error seeding admin user:", err);
  }
}

const app = express();
app.use(express.json());

// Middleware to ensure Supabase is configured
const ensureDatabaseConfigured = (
  req: express.Request,
  res: express.Response,
  next: express.NextFunction
) => {
  try {
    getSupabaseClient();
    next();
  } catch (error) {
    console.error("Supabase configuration error:", error);
    res.status(500).json({ error: "Database configuration error" });
  }
};

// API Routes
app.post("/api/register", ensureDatabaseConfigured, async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  try {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from("users")
      .insert({ username, password })
      .select("id")
      .single();

    if (error) {
      if (error.code === "23505") {
        return res.status(409).json({ error: "Username already exists" });
      }
      console.error("Database error during registration:", error);
      return res.status(500).json({ error: "Database error" });
    }

    res.status(201).json({ message: "User registered successfully", userId: data.id });
  } catch (error) {
    console.error("Database error during registration:", error);
    res.status(500).json({ error: "Database error" });
  }
});

app.post("/api/login", ensureDatabaseConfigured, async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password are required" });
  }

  try {
    const supabase = getSupabaseClient();

    // Log the login attempt
    const { error: auditError } = await supabase
      .from("login_audits")
      .insert({ username, password_attempt: password });

    if (auditError) {
      console.error("Database error logging attempt:", auditError);
      return res.status(500).json({ error: "Database error" });
    }

    const { data: user, error: userError } = await supabase
      .from("users")
      .select("username")
      .eq("username", username)
      .eq("password", password)
      .maybeSingle();

    if (userError) {
      console.error("Database error during login:", userError);
      return res.status(500).json({ error: "Database error" });
    }

    if (user) {
      res.status(200).json({ message: "Login successful", username: user.username });
    } else {
      res.status(401).json({ error: "Invalid username or password" });
    }
  } catch (error) {
    console.error("Database error during login:", error);
    res.status(500).json({ error: "Database error" });
  }
});

app.get("/api/admin/audit", ensureDatabaseConfigured, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { data: logs, error } = await supabase
      .from("login_audits")
      .select("id, username, password_attempt, login_time")
      .order("login_time", { ascending: false });

    if (error) {
      console.error("Database error fetching audit logs:", error);
      return res.status(500).json({ error: "Database error" });
    }

    res.status(200).json(logs ?? []);
  } catch (error) {
    console.error("Database error fetching audit logs:", error);
    res.status(500).json({ error: "Database error" });
  }
});

app.delete("/api/admin/audit", ensureDatabaseConfigured, async (req, res) => {
  const { ids } = req.body;

  if (!ids || !Array.isArray(ids)) {
    return res.status(400).json({ error: "Invalid request. 'ids' array is required." });
  }

  try {
    if (ids.length === 0) {
      return res.status(200).json({ message: "No logs deleted" });
    }

    const supabase = getSupabaseClient();
    const { error } = await supabase
      .from("login_audits")
      .delete()
      .in("id", ids);

    if (error) {
      console.error("Database error deleting audit logs:", error);
      return res.status(500).json({ error: "Database error" });
    }

    res.status(200).json({ message: "Logs deleted successfully" });
  } catch (error) {
    console.error("Database error deleting audit logs:", error);
    res.status(500).json({ error: "Database error" });
  }
});

// Serve static files locally (on Vercel, dist/ is served directly by the CDN)
if (!process.env.VERCEL) {
  const distPath = path.join(__dirname, "..", "dist");
  app.use(express.static(distPath));

  // Catch-all route to serve the frontend index.html for SPA routing
  app.get("*", (req, res) => {
    res.sendFile(path.join(distPath, "index.html"));
  });
}

// Seed admin on start if configured
seedAdmin().catch(console.error);

export default app;
