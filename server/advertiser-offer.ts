// Advertiser Offer outreach — admin-only (Marc) one-by-one personalised sends
// of the trade "downturn tier upgrade" EDM offer, with a per-recipient intro
// paragraph and a full send log.
import type { Express, Request, Response, NextFunction } from "express";
import { sqlite } from "./storage";
import { buildAdvertiserOfferEmail, ADVERTISER_OFFER_SUBJECT } from "./advertiser-offer-email";

function requireAdmin(req: any, res: Response, next: NextFunction) {
  if (!req.session?.authenticated || req.session?.role !== "admin") {
    return res.status(403).json({ message: "Admin only" });
  }
  next();
}

export function registerAdvertiserOfferRoutes(app: Express) {
  // ─── Live preview of the base template (optionally with an intro) ────────
  app.post("/api/advertiser-offer/preview", requireAdmin, (req: any, res) => {
    const introText = String(req.body?.introText || "");
    const { html, subject } = buildAdvertiserOfferEmail({ introText });
    res.json({ html, subject });
  });

  // ─── Send one personalised copy ───────────────────────────────────────────
  app.post("/api/advertiser-offer/send", requireAdmin, async (req: any, res) => {
    const name = String(req.body?.name || "").trim();
    const email = String(req.body?.email || "").trim();
    const company = String(req.body?.company || "").trim();
    const introText = String(req.body?.introText || "").trim();
    const leadId = req.body?.leadId ? Number(req.body.leadId) : null;

    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return res.status(400).json({ message: "A valid recipient email is required" });
    }
    if (!name) {
      return res.status(400).json({ message: "Recipient name is required" });
    }

    const { html, subject } = buildAdvertiserOfferEmail({ introText });
    const { sendEmail } = await import("./email");

    const result = await sendEmail({
      to: email,
      toName: name,
      subject,
      html,
    });

    const sentBy = req.session?.username || "unknown";
    sqlite.prepare(`
      INSERT INTO advertiser_offer_sends
        (recipient_name, recipient_email, recipient_company, intro_text, subject, lead_id, sent_by, status, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name, email, company || null, introText || null, subject, leadId || null, sentBy,
      result.ok ? "sent" : "failed", result.ok ? null : (result.error || "unknown error")
    );

    if (leadId) {
      try {
        sqlite.prepare(`UPDATE pitch_inbound_leads SET status = 'contacted', updated_at = datetime('now') WHERE id = ? AND status = 'new'`).run(leadId);
      } catch {}
    }

    if (!result.ok) {
      return res.status(502).json({ message: "Send failed", error: result.error });
    }
    res.json({ ok: true });
  });

  // ─── Send log ──────────────────────────────────────────────────────────
  app.get("/api/advertiser-offer/sends", requireAdmin, (_req, res) => {
    const rows = sqlite.prepare(`
      SELECT id, recipient_name, recipient_email, recipient_company, intro_text,
             subject, lead_id, sent_by, status, error, created_at
      FROM advertiser_offer_sends
      ORDER BY created_at DESC
      LIMIT 500
    `).all();
    res.json({ sends: rows });
  });

  // ─── Quick recipient lookup against existing inbound leads (optional helper) ──
  app.get("/api/advertiser-offer/leads", requireAdmin, (req, res) => {
    const search = String(req.query.search || "").trim();
    const where: string[] = [];
    const params: any[] = [];
    if (search) {
      where.push("(LOWER(name) LIKE ? OR LOWER(company) LIKE ? OR LOWER(email) LIKE ?)");
      const s = `%${search.toLowerCase()}%`;
      params.push(s, s, s);
    }
    const rows = sqlite.prepare(`
      SELECT id, name, company, email, region, status
      FROM pitch_inbound_leads
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY created_at DESC
      LIMIT 50
    `).all(...params);
    res.json({ leads: rows });
  });
}
