// Advertiser Offer outreach — admin-only (Marc) one-by-one personalised sends
// of the trade "downturn tier upgrade" EDM offer, with a per-recipient intro
// paragraph and a full send log.
import type { Express, Request, Response, NextFunction } from "express";
import crypto from "node:crypto";
import { sqlite } from "./storage";
import { buildAdvertiserOfferEmail, ADVERTISER_OFFER_SUBJECT } from "./advertiser-offer-email";

// The ANZ regional trade media kit (StereoNET PULSE media_kits.id = 2,
// slug 'trade-anz'). The Advertiser Offer CTA always links here — each send
// gets its own tracked share so we know exactly who's opened it.
const ANZ_KIT_ID = 2;

function genToken(len = 24): string {
  return crypto.randomBytes(len).toString("base64url").slice(0, len);
}
function genShareSlug(prospect: string): string {
  const safe = String(prospect || "offer").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "offer";
  const stamp = Math.floor(Date.now() / 1000).toString(36);
  const rand = Math.random().toString(36).slice(2, 6);
  return `advertiser-offer-${safe}-${stamp}${rand}`;
}
function genUniqueShareSlug(prospect: string): string {
  for (let attempt = 0; attempt < 8; attempt++) {
    const candidate = genShareSlug(prospect);
    const clash = sqlite.prepare(`SELECT 1 FROM media_kit_shares WHERE slug = ? LIMIT 1`).get(candidate);
    if (!clash) return candidate;
  }
  return `advertiser-offer-${crypto.randomBytes(6).toString("hex")}`;
}

// Creates a fresh tracked share of the ANZ media kit for this one recipient
// and returns its public magic link. Re-used (not re-created) every time
// a send happens — tracking is per-send, exactly like PITCH's own Quick Send.
function createAnzKitShare(args: { name: string; email: string; company?: string | null }): { shareId: number; magicLink: string } {
  const slug = genUniqueShareSlug(args.company || args.name);
  const token = genToken(24);
  const expiry = (() => { const d = new Date(); d.setDate(d.getDate() + 180); return d.toISOString(); })();
  const r = sqlite.prepare(`
    INSERT INTO media_kit_shares (kit_id, slug, magic_token, prospect_name, prospect_email, prospect_company, note, expires_at, sent_at, proposal_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'sent')
  `).run(ANZ_KIT_ID, slug, token, args.name, args.email, args.company || null, "Advertiser Offer outreach", expiry);
  const shareId = Number(r.lastInsertRowid);
  const magicLink = `https://dashboard.stereonet.com/kit/${slug}?t=${token}`;
  return { shareId, magicLink };
}

function requireAdmin(req: any, res: Response, next: NextFunction) {
  if (!req.session?.authenticated || req.session?.role !== "admin") {
    return res.status(403).json({ message: "Admin only" });
  }
  next();
}

export function registerAdvertiserOfferRoutes(app: Express) {
  // ─── Live preview of the base template (optionally with an intro) ────────
  // Preview never mints a real tracked share — uses a placeholder link so the
  // "LOCK IN MY RATE" / "REQUEST A MEDIA KIT" buttons render correctly without
  // polluting the ANZ kit's share list with throwaway preview rows.
  app.post("/api/advertiser-offer/preview", requireAdmin, (req: any, res) => {
    const introText = String(req.body?.introText || "");
    const { html, subject } = buildAdvertiserOfferEmail({ introText, magicLink: "https://dashboard.stereonet.com/kit/trade-anz-preview" });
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

    const { shareId, magicLink } = createAnzKitShare({ name, email, company });
    const { html, subject } = buildAdvertiserOfferEmail({ introText, magicLink });
    const { sendEmail } = await import("./email");

    const result = await sendEmail({
      to: email,
      toName: name,
      subject,
      html,
      fromName: "Marc @ StereoNET",
      bcc: "jasonsexton@stereonet.com",
    });

    const sentBy = req.session?.username || "unknown";
    sqlite.prepare(`
      INSERT INTO advertiser_offer_sends
        (recipient_name, recipient_email, recipient_company, intro_text, subject, lead_id, sent_by, status, error, share_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      name, email, company || null, introText || null, subject, leadId || null, sentBy,
      result.ok ? "sent" : "failed", result.ok ? null : (result.error || "unknown error"), shareId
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
  // Joins the per-send media_kit_shares row so we can show real open tracking
  // (has the recipient actually opened their ANZ media kit link) instead of
  // just whether the email left SendGrid.
  app.get("/api/advertiser-offer/sends", requireAdmin, (_req, res) => {
    const rows = sqlite.prepare(`
      SELECT a.id, a.recipient_name, a.recipient_email, a.recipient_company, a.intro_text,
             a.subject, a.lead_id, a.sent_by, a.status, a.error, a.created_at,
             s.slug AS kit_slug, s.magic_token AS kit_token,
             s.view_count AS kit_views, s.first_viewed_at AS kit_first_viewed, s.last_viewed_at AS kit_last_viewed
      FROM advertiser_offer_sends a
      LEFT JOIN media_kit_shares s ON s.id = a.share_id
      ORDER BY a.created_at DESC
      LIMIT 500
    `).all() as any[];
    res.json({
      sends: rows.map(r => ({
        ...r,
        kit_link: r.kit_slug && r.kit_token ? `https://dashboard.stereonet.com/kit/${r.kit_slug}?t=${r.kit_token}` : null,
        opened: !!(r.kit_views && r.kit_views > 0),
      })),
    });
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
