const express = require("express");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const Database = require("better-sqlite3");

const app = express();
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const ADMIN_ACCOUNT = process.env.ADMIN_ACCOUNT || "vietkite123";
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "@vietkite456";
const DB_PATH = path.join(ROOT, "vietkite.db");

const db = new Database(DB_PATH);
const sessions = new Map();

app.use(express.json({ limit: "30mb" }));
app.use((req, res, next) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PUT,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") return res.sendStatus(204);
  next();
});

db.exec(`
CREATE TABLE IF NOT EXISTS tours (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  html_content TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);

function nowIso() {
  return new Date().toISOString();
}

function sanitizeSlug(input) {
  const safe = String(input || "")
    .toLowerCase()
    .trim()
    .replace(/\.html$/i, "")
    .replace(/[^a-z0-9-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return safe;
}

function getTitleFromHtml(content) {
  const m = String(content || "").match(/<title>([\s\S]*?)<\/title>/i);
  return m ? m[1].trim() : "";
}

function applyTitle(content, title) {
  if (!title) return content;
  if (/<title>[\s\S]*?<\/title>/i.test(content)) {
    return content.replace(/<title>[\s\S]*?<\/title>/i, `<title>${title}</title>`);
  }
  return content.replace(/<head[^>]*>/i, (headTag) => `${headTag}\n<title>${title}</title>`);
}

function tourToMeta(row) {
  return {
    slug: row.slug,
    title: row.title,
    updatedAt: row.updated_at
  };
}

function buildFallbackHtml(title) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
</head>
<body>
  <h1>${title}</h1>
  <p>Noi dung landing page moi. Hay sua trong trang admin.</p>
</body>
</html>`;
}

function syncToursFromHtmlFiles() {
  const entries = fs.readdirSync(ROOT, { withFileTypes: true });
  const insertStmt = db.prepare(`
    INSERT INTO tours (slug, title, html_content, created_at, updated_at)
    VALUES (@slug, @title, @htmlContent, @createdAt, @updatedAt)
  `);
  const existsStmt = db.prepare(`SELECT 1 FROM tours WHERE slug = ? LIMIT 1`);

  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!e.name.toLowerCase().endsWith(".html")) continue;
    if (e.name.toLowerCase() === "admin.html") continue;

    const slug = sanitizeSlug(e.name);
    if (!slug || existsStmt.get(slug)) continue;
    const fullPath = path.join(ROOT, e.name);
    const html = fs.readFileSync(fullPath, "utf8");
    const title = getTitleFromHtml(html) || e.name;
    const ts = nowIso();
    insertStmt.run({ slug, title, htmlContent: html, createdAt: ts, updatedAt: ts });
  }
}

function auth(req, res, next) {
  const authHeader = req.headers.authorization || "";
  const token = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
  if (!token || !sessions.has(token)) {
    return res.status(401).json({ message: "Unauthorized" });
  }
  next();
}

app.get("/", (req, res) => res.redirect("/admin.html"));
app.use(express.static(ROOT));

app.post("/api/login", (req, res) => {
  const { account, password } = req.body || {};
  if (account !== ADMIN_ACCOUNT || password !== ADMIN_PASSWORD) {
    return res.status(401).json({ message: "Sai tai khoan hoac mat khau" });
  }
  const token = crypto.randomBytes(24).toString("hex");
  sessions.set(token, { createdAt: Date.now() });
  res.json({ token });
});

app.get("/api/tours", auth, (req, res) => {
  syncToursFromHtmlFiles();
  const rows = db.prepare(`SELECT slug,title,updated_at FROM tours ORDER BY updated_at DESC`).all();
  res.json({ tours: rows.map(tourToMeta) });
});

app.get("/api/tours/:slug", auth, (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  if (!slug) return res.status(400).json({ message: "Slug khong hop le" });
  const row = db.prepare(`SELECT slug,title,html_content,updated_at FROM tours WHERE slug = ?`).get(slug);
  if (!row) return res.status(404).json({ message: "Khong tim thay tour" });
  res.json({
    slug: row.slug,
    title: row.title,
    htmlContent: row.html_content,
    updatedAt: row.updated_at
  });
});

app.post("/api/tours", auth, (req, res) => {
  const slug = sanitizeSlug(req.body?.slug);
  const title = String(req.body?.title || "").trim();
  const templateSlug = sanitizeSlug(req.body?.templateSlug || "");
  if (!slug || !title) return res.status(400).json({ message: "Can nhap slug va title" });

  const exists = db.prepare(`SELECT 1 FROM tours WHERE slug = ?`).get(slug);
  if (exists) return res.status(409).json({ message: "Tour da ton tai" });

  let html = buildFallbackHtml(title);
  if (templateSlug) {
    const template = db.prepare(`SELECT html_content FROM tours WHERE slug = ?`).get(templateSlug);
    if (template) html = applyTitle(template.html_content, title);
  }

  const ts = nowIso();
  db.prepare(`
    INSERT INTO tours (slug, title, html_content, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?)
  `).run(slug, title, html, ts, ts);

  res.status(201).json({ message: "Da tao tour", slug });
});

app.put("/api/tours/:slug", auth, (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  const title = String(req.body?.title || "").trim();
  const htmlContent = String(req.body?.htmlContent || "");
  if (!slug || !title || !htmlContent.trim()) {
    return res.status(400).json({ message: "Du lieu khong hop le" });
  }
  const exists = db.prepare(`SELECT 1 FROM tours WHERE slug = ?`).get(slug);
  if (!exists) return res.status(404).json({ message: "Khong tim thay tour" });

  const ts = nowIso();
  db.prepare(`
    UPDATE tours
    SET title = ?, html_content = ?, updated_at = ?
    WHERE slug = ?
  `).run(title, applyTitle(htmlContent, title), ts, slug);

  res.json({ message: "Da luu tour", slug });
});

app.put("/api/tours/:slug/rename", auth, (req, res) => {
  const oldSlug = sanitizeSlug(req.params.slug);
  const newSlug = sanitizeSlug(req.body?.newSlug);
  const newTitle = String(req.body?.newTitle || "").trim();
  if (!oldSlug || !newSlug) return res.status(400).json({ message: "Slug khong hop le" });

  const current = db.prepare(`SELECT * FROM tours WHERE slug = ?`).get(oldSlug);
  if (!current) return res.status(404).json({ message: "Khong tim thay tour" });
  if (oldSlug !== newSlug) {
    const exists = db.prepare(`SELECT 1 FROM tours WHERE slug = ?`).get(newSlug);
    if (exists) return res.status(409).json({ message: "Slug moi da ton tai" });
  }

  const nextTitle = newTitle || current.title;
  const nextHtml = applyTitle(current.html_content, nextTitle);
  const ts = nowIso();

  db.prepare(`
    UPDATE tours
    SET slug = ?, title = ?, html_content = ?, updated_at = ?
    WHERE slug = ?
  `).run(newSlug, nextTitle, nextHtml, ts, oldSlug);

  res.json({ message: "Da doi ten tour", slug: newSlug });
});

app.get("/t/:slug", (req, res) => {
  const slug = sanitizeSlug(req.params.slug);
  if (!slug) return res.status(404).send("Not found");
  const row = db.prepare(`SELECT html_content FROM tours WHERE slug = ?`).get(slug);
  if (!row) return res.status(404).send("Not found");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.send(row.html_content);
});

syncToursFromHtmlFiles();

app.listen(PORT, () => {
  console.log(`VietKite app running at http://localhost:${PORT}`);
});
