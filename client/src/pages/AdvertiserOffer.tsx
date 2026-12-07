// Advertiser Offer outreach — admin-only (Marc). Personalise an intro
// paragraph per recipient, preview the full EDM, send one at a time via
// SendGrid, and keep a log of exactly who's been sent what.
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { Send, Eye, EyeOff, ShieldAlert, CheckCircle2, XCircle, MailOpen, ExternalLink } from "lucide-react";

interface SendRow {
  id: number;
  recipient_name: string;
  recipient_email: string;
  recipient_company: string | null;
  intro_text: string | null;
  subject: string;
  lead_id: number | null;
  sent_by: string;
  status: string;
  error: string | null;
  created_at: string;
  kit_link: string | null;
  kit_views: number | null;
  kit_first_viewed: string | null;
  opened: boolean;
}

export default function AdvertiserOffer() {
  const { data: me } = useQuery<{ username: string; role: string }>({
    queryKey: ["/api/admin/me"],
    queryFn: () => apiRequest("GET", "/api/admin/me").then(r => r.json()),
    staleTime: 300000,
  });

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [company, setCompany] = useState("");
  const [introText, setIntroText] = useState("");
  const [showPreview, setShowPreview] = useState(false);
  const [previewHtml, setPreviewHtml] = useState<string | null>(null);
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: sendsData, isLoading: sendsLoading } = useQuery<{ sends: SendRow[] }>({
    queryKey: ["/api/advertiser-offer/sends"],
    queryFn: () => apiRequest("GET", "/api/advertiser-offer/sends").then(r => r.json()),
    enabled: me?.role === "admin",
    refetchInterval: 15000,
  });

  const previewMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/advertiser-offer/preview", { introText }).then(r => r.json()),
    onSuccess: (data) => { setPreviewHtml(data.html); setShowPreview(true); },
    onError: () => toast({ title: "Preview failed", variant: "destructive" }),
  });

  const sendMutation = useMutation({
    mutationFn: () => apiRequest("POST", "/api/advertiser-offer/send", { name, email, company, introText }).then(r => r.json()),
    onSuccess: () => {
      toast({ title: `Sent to ${name} (${email})` });
      setName(""); setEmail(""); setCompany(""); setIntroText("");
      setShowPreview(false); setPreviewHtml(null);
      qc.invalidateQueries({ queryKey: ["/api/advertiser-offer/sends"] });
    },
    onError: (e: any) => toast({ title: "Send failed", description: e?.message || "Unknown error", variant: "destructive" }),
  });

  if (me && me.role !== "admin") {
    return (
      <div className="flex h-full items-center justify-center text-muted-foreground">
        <div className="flex items-center gap-2"><ShieldAlert className="w-5 h-5" /> Admin only.</div>
      </div>
    );
  }

  const canSend = name.trim() && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());

  return (
    <div className="h-full overflow-y-auto p-6 space-y-6 max-w-5xl mx-auto">
      <div>
        <h1 className="text-2xl font-bold">Advertiser Offer</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Send the downturn tier-upgrade EDM one prospect at a time, with your own intro note on top. Admin-only — every send is logged below.
        </p>
      </div>

      <Card>
        <CardHeader><CardTitle className="text-base">Recipient</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Name</label>
              <Input value={name} onChange={e => setName(e.target.value)} placeholder="Jane Smith" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Email</label>
              <Input value={email} onChange={e => setEmail(e.target.value)} placeholder="jane@brand.com" type="email" />
            </div>
            <div>
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Company (optional)</label>
              <Input value={company} onChange={e => setCompany(e.target.value)} placeholder="Brand Co." />
            </div>
          </div>
          <div>
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Personal intro (optional — appears above the offer, blank paragraphs become new lines)</label>
            <Textarea
              value={introText}
              onChange={e => setIntroText(e.target.value)}
              placeholder={`Hi ${name.split(" ")[0] || "there"}, it's been a while since we last spoke about advertising with StereoNET...`}
              rows={5}
            />
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => previewMutation.mutate()} disabled={previewMutation.isPending}>
              {showPreview ? <EyeOff className="w-4 h-4 mr-1.5" /> : <Eye className="w-4 h-4 mr-1.5" />}
              {showPreview ? "Refresh preview" : "Preview"}
            </Button>
            <Button onClick={() => sendMutation.mutate()} disabled={!canSend || sendMutation.isPending} className="ml-auto">
              <Send className="w-4 h-4 mr-1.5" />
              {sendMutation.isPending ? "Sending…" : "Send to this recipient"}
            </Button>
          </div>
        </CardContent>
      </Card>

      {showPreview && previewHtml && (
        <Card>
          <CardHeader><CardTitle className="text-base">Preview</CardTitle></CardHeader>
          <CardContent>
            <iframe
              title="EDM preview"
              srcDoc={previewHtml}
              className="w-full border border-border rounded"
              style={{ height: 900, background: "#0D0D0D" }}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader><CardTitle className="text-base">Send log</CardTitle></CardHeader>
        <CardContent>
          {sendsLoading ? (
            <div className="text-sm text-muted-foreground">Loading…</div>
          ) : !sendsData?.sends?.length ? (
            <div className="text-sm text-muted-foreground">No sends yet.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground border-b border-border">
                    <th className="py-2 pr-4">When</th>
                    <th className="py-2 pr-4">Recipient</th>
                    <th className="py-2 pr-4">Company</th>
                    <th className="py-2 pr-4">Intro</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Opened?</th>
                  </tr>
                </thead>
                <tbody>
                  {sendsData.sends.map(s => (
                    <tr key={s.id} className="border-b border-border/50">
                      <td className="py-2 pr-4 whitespace-nowrap text-muted-foreground">{new Date(s.created_at + "Z").toLocaleString()}</td>
                      <td className="py-2 pr-4">
                        <div className="font-medium">{s.recipient_name}</div>
                        <div className="text-xs text-muted-foreground">{s.recipient_email}</div>
                      </td>
                      <td className="py-2 pr-4">{s.recipient_company || "—"}</td>
                      <td className="py-2 pr-4 max-w-xs truncate text-muted-foreground" title={s.intro_text || ""}>{s.intro_text || "—"}</td>
                      <td className="py-2 pr-4">
                        {s.status === "sent" ? (
                          <span className="inline-flex items-center gap-1 text-green-500"><CheckCircle2 className="w-3.5 h-3.5" /> Sent</span>
                        ) : (
                          <span className="inline-flex items-center gap-1 text-red-500" title={s.error || ""}><XCircle className="w-3.5 h-3.5" /> Failed</span>
                        )}
                      </td>
                      <td className="py-2 pr-4">
                        {s.opened ? (
                          <span className="inline-flex items-center gap-1 text-green-500" title={s.kit_first_viewed ? `First opened ${new Date(s.kit_first_viewed + "Z").toLocaleString()}` : ""}>
                            <MailOpen className="w-3.5 h-3.5" /> Opened{s.kit_views ? ` (${s.kit_views})` : ""}
                          </span>
                        ) : (
                          <span className="text-muted-foreground">Not yet</span>
                        )}
                        {s.kit_link && (
                          <a href={s.kit_link} target="_blank" rel="noopener noreferrer" className="ml-2 inline-flex items-center text-muted-foreground hover:text-foreground" title="Open their tracked ANZ media kit link">
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
