"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Board, useBoard } from "../_components/board";
import { useAdmin } from "../_components/context";
import { useFeedback } from "../_components/feedback";
import { Icon } from "../_components/icons";
import {
  Avatar, Badge, Button, ButtonLink, Drawer, KV, LoadError, PageHeader, SearchInput, Section, Segmented, StatusBadge, Toolbar,
} from "../_components/ui";
import { qs, useQuery, useSearchText } from "../_lib/api";
import { ago, titleOf, when, whatsapp } from "../_lib/format";
import { INQUIRY_STATUS, LISTING_STATUS } from "../_lib/labels";
import type { InquiryRow } from "../_lib/types";

/*
 * Every message sent to a listing's owner (GET/PATCH /api/admin/inquiries),
 * on a board with a column per status: drag a card, or use its menu, to
 * move it along. Owners answer inquiries themselves; the status is for the
 * team's own tracking.
 */

const DEFAULTS = { q: "", property: "" };
const STATUSES = ["new", "read", "replied", "closed"];
const canMove = (from: string, to: string) => from !== to && STATUSES.includes(to);

export default function InquiriesPage() {
  const { api, refreshOverview } = useAdmin();
  const { toast } = useFeedback();
  const [query, setQuery] = useQuery(DEFAULTS);
  const [text, setText] = useSearchText(query.q, q => setQuery({ q }));
  const board = useBoard<InquiryRow>({
    api,
    path: "/api/admin/inquiries",
    key: "inquiries",
    statuses: STATUSES,
    query: qs({ q: query.q, property: query.property }),
  });
  const [openId, setOpenId] = useState<string | null>(null);
  const { columns, place, reload } = board;
  const open = (columns && openId ? Object.values(columns).flatMap(c => c.rows).find(r => r.id === openId) : null) ?? null;

  useEffect(() => setOpenId(null), [query.property]);

  async function move(r: InquiryRow, to: string) {
    if (!canMove(r.status, to)) return;
    place(r.id, to);
    try {
      await api("/api/admin/inquiries", { method: "PATCH", body: { id: r.id, status: to } });
      toast({ tone: "good", title: `Marked as ${INQUIRY_STATUS[to].label.toLowerCase()}`, body: `From ${r.name}` });
    } catch (e) {
      toast({ tone: "bad", title: "Couldn't change the status", body: (e as Error).message });
      await reload();
    }
    void refreshOverview();
  }

  return (
    <>
      <PageHeader
        title="Inquiries"
        subtitle="Messages sent to owners, newest first. Drag one to another column to change its status."
        actions={<Button icon="refresh" variant="ghost" onClick={() => void reload()} loading={board.loading && !!columns}>Refresh</Button>}
      />

      <Toolbar>
        <SearchInput value={text} onChange={setText} placeholder="Search name, email, phone or message" label="Search inquiries" />
        {query.property && (
          <button type="button" className="adm-filter-pill" onClick={() => setQuery({ property: "" })}>
            One listing&apos;s inquiries <Icon name="x" size={13} />
          </button>
        )}
      </Toolbar>

      {board.error && <LoadError error={board.error} onRetry={() => void reload()} />}

      <Board
        label="Inquiries by status"
        statuses={STATUSES}
        labels={INQUIRY_STATUS}
        board={board}
        canMove={canMove}
        onMove={(r, to) => void move(r, to)}
        onOpen={r => setOpenId(r.id)}
        cardLabel={r => `From ${r.name}, about ${titleOf(r.properties)}`}
        empty={{ new: query.q ? "No new inquiries match" : "No new inquiries" }}
        card={r => (
          <>
            <div className="adm-bc-title">
              <span className="adm-bc-who">
                <Avatar name={r.name} email={r.email} seed={r.email ?? r.name} size={22} />
                <span>{r.name}</span>
              </span>
            </div>
            <p className="adm-bc-text is-3" dir="auto">{r.message}</p>
            <div className="adm-bc-listing">
              {r.properties?.cover ? <img src={r.properties.cover} alt="" loading="lazy" /> : <span className="adm-bc-noimg" aria-hidden="true" />}
              <span>{titleOf(r.properties)}</span>
            </div>
            <div className="adm-bc-foot">
              <span className="adm-bc-who"><span dir="ltr">{r.phone || r.email || (r.sender_id ? "Signed in" : "Guest")}</span></span>
              <span title={when(r.created_at)}>{ago(r.created_at)}</span>
            </div>
          </>
        )}
      />

      <Drawer
        open={!!open}
        onClose={() => setOpenId(null)}
        title={open ? `From ${open.name}` : ""}
        subtitle={open ? `Received ${when(open.created_at)}` : undefined}
      >
        {open && (
          <>
            <Section title="Status">
              <Segmented
                label="Status"
                value={open.status}
                onChange={s => void move(open, s)}
                options={STATUSES.map(s => ({ value: s, label: INQUIRY_STATUS[s].label }))}
              />
              <p className="adm-hint">Owners answer inquiries themselves; this status is for tracking them here.</p>
            </Section>

            <Section title="Message">
              <blockquote className="adm-quote" dir="auto">{open.message}</blockquote>
            </Section>

            <Section title="Sender">
              <KV
                items={[
                  { k: "Name", v: <>{open.name} {open.sender_id ? <Badge tone="info">Signed in</Badge> : <Badge>Guest</Badge>}</> },
                  { k: "Email", v: open.email ? <a href={`mailto:${encodeURIComponent(open.email)}`}>{open.email}</a> : "—" },
                  { k: "Phone", v: open.phone ? <span dir="ltr">{open.phone}</span> : "—" },
                ]}
              />
              <div className="adm-actions">
                {open.email && <ButtonLink href={`mailto:${encodeURIComponent(open.email)}`} external icon="mail" size="sm">Email</ButtonLink>}
                {open.phone && <ButtonLink href={`tel:${open.phone}`} external icon="phone" size="sm">Call</ButtonLink>}
                {open.phone && <ButtonLink href={whatsapp(open.phone)} external icon="message" size="sm">WhatsApp</ButtonLink>}
              </div>
            </Section>

            <Section title="Listing" aside={<Link className="adm-section-link" href={`/admin/listings?q=${open.property_id}`}>Open listing</Link>}>
              <KV
                items={[
                  { k: "Listing", v: titleOf(open.properties) },
                  ...(open.properties ? [{ k: "Status", v: <StatusBadge map={LISTING_STATUS} value={open.properties.status} /> }] : []),
                  { k: "Owner", v: open.owner?.full_name || "—" },
                  { k: "Owner's phone", v: open.owner?.phone ? <span dir="ltr">{open.owner.phone}</span> : "—" },
                  { k: "All its inquiries", v: <Link href={`/admin/inquiries?property=${open.property_id}`}>See all</Link> },
                ]}
              />
            </Section>
          </>
        )}
      </Drawer>
    </>
  );
}
