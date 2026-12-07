// Advertiser Offer outreach — region-gated, one-by-one personalised sends of
// the trade "downturn tier upgrade" EDM offer, with a per-recipient intro
// paragraph and a full send log. Each region has its own linked media kit,
// its own From display name / Reply-To, and its own BCC list. Access is
// role=admin (sees every region) or a per-user allowlist (advertiser_offer_regions).
import type { Express, Request, Response, NextFunction } from "express";
import crypto from "node:crypto";
import { sqlite, storage } from "./storage";
import { buildAdvertiserOfferEmail } from "./advertiser-offer-email";

export type AdvertiserOfferRegion = "anz" | "uk";

interface RegionConfig {
  kitId: number;
  kitSlug: string;
  label: string;
  fromName: string;
  replyTo?: string;   // falls back to sendEmail's default catchAll (Marc) when omitted
  bccExtra: string[]; // additional BCC addresses beyond the automatic catch-all
}

// StereoNET PULSE media_kits.id for each region's canonical trade kit.
// anz -> id 2 (slug 'trade-anz'), uk -> id 3 (slug 'trade-uk-eu').
export const ADVERTISER_OFFER_REGIONS: Record<AdvertiserOfferRegion, RegionConfig> = {
  anz: {
    kitId: 2,
    kitSlug: "trade-anz",
    label: "ANZ",
    fromName: "Marc @ StereoNET",
    bccExtra: ["jasonsexton@stereonet.com"],
  },
  uk: {
    kitId: 3,
    kitSlug: "trade-uk-eu",
    label: "UK",
    fromName: "Justin @ StereoNET",
    // SendGrid can only send verified mail from admin@/marc@stereonet.com, so the
    // "From" address itself cannot be Justin's - replies need to land with him directly.
    replyTo: "justinbird@stereonet.com",
    bccExtra: [],
  },
};

function isValidRegion(r: any): r is AdvertiserOfferRegion {
  return r === "anz" || r === "uk";
}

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

// Creates a fresh tracked share of the region's media kit for this one
// recipient and returns its public magic link. A new share every send -
// tracking is per-send, exactly like PITCH's own Quick Send.
function createRegionKitShare(region: AdvertiserOfferRegion, args: { name: string; email: string; company?: string | null }): { shareId: number; magicLink: string } {
  const cfg = ADVERTISER_OFFER_REGIONS[region];
  const slug = genUniqueShareSlug(args.company || args.name);
  const token = genToken(24);
  const expiry = (() => { const d = new Date(); d.setDate(d.getDate() + 180); return d.toISOString(); })();
  const r = sqlite.prepare(`
    INSERT INTO media_kit_shares (kit_id, slug, magic_token, prospect_name, prospect_email, prospect_company, note, expires_at, sent_at, proposal_state)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), 'sent')
  `).run(cfg.kitId, slug, token, args.name, args.email, args.company || null, `Advertiser Offer outreach (${cfg.label})`, expiry);
  const shareId = Number(r.lastInsertRowid);
  const magicLink = `https://dashboard.stereonet.com/kit/${slug}?t=${token}`;
  return { shareId, magicLink };
}

function userAccessibleRegions(req: any): AdvertiserOfferRegion[] {
  if (!req.session?.authenticated) return [];
  if (req.session?.role === "admin") return Object.keys(ADVERTISER_OFFER_REGIONS) as AdvertiserOfferRegion[];
  const username = req.session?.username;
  const dbUser: any = username ? storage.getUser(username) : null;
  const csv = String(dbUser?.advertiser_offer_regions || "");
  return csv.split(",").map(s => s.trim()).filter(isValidRegion) as AdvertiserOfferRegion[];
}

// Reads `region` from the body (sends/previews) or query (GETs), confirms it's
// a real region, and confirms this session is allowed to use it.
function requireRegionAccess(req: any, res: Response, next: NextFunction) {
  if (!req.session?.authenticated) {
    return res.status(401).json({ message: "Not authenticated" });
  }
  const region = req.body?.region || req.query?.region;
  if (!isValidRegion(region)) {
    return res.status(400).json({ message: "A valid region ('anz' or 'uk') is required" });
  }
  const allowed = userAccessibleRegions(req);
  if (!allowed.includes(region)) {
    return res.status(403).json({ message: "You don't have access to this region's Advertiser Offer" });
  }
  (req as any)._region = region as AdvertiserOfferRegion;
  next();
}

export function registerAdvertiserOfferRoutes(app: Express) {
  // --- Which regions can this user see? (drives the tab bar / region picker) --
  app.get("/api/advertiser-offer/my-regions", (req: any, res) => {
    const regions = userAccessibleRegions(req);
    res.json({
      regions: regions.map(key => ({ key, label: ADVERTISER_OFFER_REGIONS[key].label })),
    });
  });

  // --- Live preview of the base template (optionally with an intro) ----------
  // Preview never mints a real tracked share - uses a placeholder link so the
  // CTA buttons render correctly without polluting the kit's share list.
  app.post("/api/advertiser-offer/preview", requireRegionAccess, (req: any, res) => {
    const region: AdvertiserOfferRegion = req._region;
    const cfg = ADVERTISER_OFFER_REGIONS[region];
    const introText = String(req.body?.introText || "");
    const { html, subject } = buildAdvertiserOfferEmail({ introText, magicLink: `https://dashboard.stereonet.com/kit/${cfg.kitSlug}-preview` });
    res.json({ html, subject });
  });

  // --- Send one personalised copy ---------------------------------------------
  app.post("/api/advertiser-offer/send", requireRegionAccess, async (req: any, res) => {
    const region: AdvertiserOfferRegion = req._region;
    const cfg = ADVERTISER_OFFER_REGIONS[region];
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

    const { shareId, magicLink } = createRegionKitShare(region, { name, email, company });
    const { html, subject } = buildAdvertiserOfferEmail({ introText, magicLink });
    const { sendEmail } = await import("./email");

    const result = await sendEmail({
      to: email,
      toName: name,
      subject,
      html,
      fromName: cfg.fromName,
      replyTo: cfg.replyTo,
      bcc: cfg.bccExtra.length ? cfg.bccExtra.join(",") : undefined,
    });

    const sentBy = req.session?.username || "unknown";
    sqlite.prepare(`
      INSERT INTO advertiser_offer_sends
        (region, recipient_name, recipient_email, recipient_company, intro_text, subject, lead_id, sent_by, status, error, share_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      region, name, email, company || null, introText || null, subject, leadId || null, sentBy,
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

  // --- Send log (region-scoped) -------------------------------------------------
  // Joins the per-send media_kit_shares row so we can show real open tracking
  // instead of just whether the email left SendGrid.
  app.get("/api/advertiser-offer/sends", requireRegionAccess, (req: any, res) => {
    const region: AdvertiserOfferRegion = req._region;
    const rows = sqlite.prepare(`
      SELECT a.id, a.region, a.recipient_name, a.recipient_email, a.recipient_company, a.intro_text,
             a.subject, a.lead_id, a.sent_by, a.status, a.error, a.created_at,
             s.slug AS kit_slug, s.magic_token AS kit_token,
             s.view_count AS kit_views, s.first_viewed_at AS kit_first_viewed, s.last_viewed_at AS kit_last_viewed
      FROM advertiser_offer_sends a
      LEFT JOIN media_kit_shares s ON s.id = a.share_id
      WHERE a.region = ?
      ORDER BY a.created_at DESC
      LIMIT 500
    `).all(region) as any[];
    res.json({
      sends: rows.map(r => ({
        ...r,
        kit_link: r.kit_slug && r.kit_token ? `https://dashboard.stereonet.com/kit/${r.kit_slug}?t=${r.kit_token}` : null,
        opened: !!(r.kit_views && r.kit_views > 0),
      })),
    });
  });

  // --- Quick recipient lookup against existing inbound leads (optional helper) --
  app.get("/api/advertiser-offer/leads", requireRegionAccess, (req: any, res) => {
    const region: AdvertiserOfferRegion = req._region;
    const search = String(req.query.search || "").trim();
    const where: string[] = ["region = ?"];
    const params: any[] = [region];
    if (search) {
      where.push("(LOWER(name) LIKE ? OR LOWER(company) LIKE ? OR LOWER(email) LIKE ?)");
      const s = `%${search.toLowerCase()}%`;
      params.push(s, s, s);
    }
    const rows = sqlite.prepare(`
      SELECT id, name, company, email, region, status
      FROM pitch_inbound_leads
      WHERE ${where.join(" AND ")}
      ORDER BY created_at DESC
      LIMIT 50
    `).all(...params);
    res.json({ leads: rows });
  });
}
