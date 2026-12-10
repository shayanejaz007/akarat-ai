"use client";

import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ApiError, type Api } from "../_lib/api";
import type { Labelled } from "../_lib/labels";
import { Icon } from "./icons";
import { Menu, MenuItem, MenuLabel, Skeleton, cx } from "./ui";

/*
 * A board of status columns, as in a CRM: every status is a column, and a
 * card moves to another status by dragging it there, or (by keyboard, or on a
 * touch screen) through its "Move to" menu. Each column loads its own pages
 * from the page's list route (?status=…&page=…), so a long column never holds
 * up the others.
 */

export type BoardRow = { id: string; status: string; created_at: string };

type Column<T> = { rows: T[]; total: number; page: number; more: boolean };
export type BoardState<T> = {
  columns: Record<string, Column<T>> | null;
  error: ApiError | null;
  loading: boolean;
  loadingMore: string | null;
  reload: () => Promise<void>;
  more: (status: string) => Promise<void>;
  /** Puts a card in another column at once, before the server has answered. */
  place: (id: string, to: string) => void;
};

export function useBoard<T extends BoardRow>(opts: {
  api: Api; path: string; key: string; statuses: string[]; query: string; oldestFirst?: (status: string) => boolean;
}): BoardState<T> {
  const { api, path, key, statuses, query, oldestFirst } = opts;
  const [columns, setColumns] = useState<Record<string, Column<T>> | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState<string | null>(null);
  const seq = useRef(0);
  const statusKey = statuses.join(",");

  const fetchPage = useCallback(async (status: string, page: number) => {
    const sep = query ? `${query}&` : "";
    const body = await api<Record<string, unknown>>(`${path}?${sep}status=${status}&page=${page}`);
    const rows = Array.isArray(body[key]) ? (body[key] as T[]) : [];
    const total = Number(body.total) || 0;
    const size = Number(body.pageSize) || rows.length;
    return { rows, total, more: (page + 1) * size < total };
  }, [api, path, key, query]);

  const reload = useCallback(async () => {
    const n = ++seq.current;
    setLoading(true);
    try {
      const got = await Promise.all(statusKey.split(",").map(s => fetchPage(s, 0)));
      if (n !== seq.current) return;
      setColumns(Object.fromEntries(statusKey.split(",").map((s, i) => [s, { ...got[i], page: 0 }])));
      setError(null);
    } catch (e) {
      if (n === seq.current) setError(e instanceof ApiError ? e : new ApiError(String(e), 0));
    } finally {
      if (n === seq.current) setLoading(false);
    }
  }, [fetchPage, statusKey]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const more = useCallback(async (status: string) => {
    const col = columns?.[status];
    if (!col || !col.more) return;
    setLoadingMore(status);
    try {
      const got = await fetchPage(status, col.page + 1);
      setColumns(c => {
        if (!c) return c;
        const seen = new Set(c[status].rows.map(r => r.id));
        return { ...c, [status]: { rows: [...c[status].rows, ...got.rows.filter(r => !seen.has(r.id))], total: got.total, page: col.page + 1, more: got.more } };
      });
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(String(e), 0));
    } finally {
      setLoadingMore(null);
    }
  }, [columns, fetchPage]);

  const place = useCallback((id: string, to: string) => {
    setColumns(c => {
      if (!c || !c[to]) return c;
      const from = Object.keys(c).find(s => c[s].rows.some(r => r.id === id));
      if (!from || from === to) return c;
      const row = { ...c[from].rows.find(r => r.id === id)!, status: to } as T;
      const older = oldestFirst?.(to) ?? false;
      const rows = [...c[to].rows, row].sort((a, b) => (older ? 1 : -1) * a.created_at.localeCompare(b.created_at));
      return {
        ...c,
        [from]: { ...c[from], rows: c[from].rows.filter(r => r.id !== id), total: Math.max(0, c[from].total - 1) },
        [to]: { ...c[to], rows, total: c[to].total + 1 },
      };
    });
  }, [oldestFirst]);

  return { columns, error, loading, loadingMore, reload, more, place };
}

export function Board<T extends BoardRow>({ label, statuses, labels, board, canMove, onMove, onOpen, card, cardLabel, hints, empty }: {
  label: string;
  statuses: string[];
  labels: Record<string, Labelled>;
  board: BoardState<T>;
  /** Whether a card may go from one status to another (both ways the same as the API's rules). */
  canMove: (from: string, to: string) => boolean;
  onMove: (row: T, to: string) => void;
  onOpen: (row: T) => void;
  card: (row: T) => ReactNode;
  /** What a screen reader says for a card. */
  cardLabel: (row: T) => string;
  hints?: Record<string, string>;
  empty?: Record<string, string>;
}) {
  const [drag, setDrag] = useState<T | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ left: false, right: false });
  const { columns } = board;

  // Whether there is more board to either side: the edge fades and an arrow scrolls it.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const check = () => {
      const max = el.scrollWidth - el.clientWidth;
      const at = Math.abs(el.scrollLeft); // negative in right-to-left layouts
      setEdges({ left: at > 4, right: max - at > 4 });
    };
    check();
    el.addEventListener("scroll", check, { passive: true });
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => {
      el.removeEventListener("scroll", check);
      ro.disconnect();
    };
  }, [columns]);

  const page = (dir: 1 | -1) => {
    const el = scroller.current;
    if (el) el.scrollBy({ left: dir * Math.max(260, el.clientWidth * 0.8), behavior: "smooth" });
  };

  const end = () => {
    setDrag(null);
    setOver(null);
  };

  // Near the board's edges, a dragged card scrolls it sideways.
  const edgeScroll = (e: DragEvent) => {
    const el = scroller.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    if (e.clientX < r.left + 70) el.scrollLeft -= 18;
    else if (e.clientX > r.right - 70) el.scrollLeft += 18;
  };

  return (
    <div className={cx("adm-board-wrap", edges.left && "can-left", edges.right && "can-right")}>
      {edges.left && (
        <button type="button" className="adm-board-edge is-left" aria-label="Scroll the board left" onClick={() => page(-1)}>
          <Icon name="chevronLeft" size={18} />
        </button>
      )}
      {edges.right && (
        <button type="button" className="adm-board-edge is-right" aria-label="Scroll the board right" onClick={() => page(1)}>
          <Icon name="chevronRight" size={18} />
        </button>
      )}
    <div className={cx("adm-board", drag && "is-dragging")} ref={scroller} onDragOver={edgeScroll} aria-label={label} role="region">
      {statuses.map(status => {
        const col = columns?.[status];
        const tone = labels[status]?.tone ?? "neutral";
        const accepts = !!drag && drag.status !== status && canMove(drag.status, status);
        const blocked = !!drag && drag.status !== status && !accepts;
        return (
          <section
            key={status}
            className={cx("adm-board-col", `is-${tone}`, accepts && "can-drop", blocked && "is-blocked", over === status && accepts && "is-over")}
            aria-label={`${labels[status]?.label ?? status}: ${col ? col.total : "loading"}`}
            onDragOver={e => {
              if (!accepts) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = "move";
              if (over !== status) setOver(status);
            }}
            onDragLeave={e => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(o => (o === status ? null : o));
            }}
            onDrop={e => {
              e.preventDefault();
              const row = drag;
              end();
              if (row && accepts) onMove(row, status);
            }}
          >
            <header className="adm-board-head">
              <span className="adm-board-dot" aria-hidden="true" />
              <h2>{labels[status]?.label ?? status}</h2>
              <span className="adm-board-count">{col ? col.total.toLocaleString("en") : "…"}</span>
            </header>
            {hints?.[status] && <p className="adm-board-hint">{hints[status]}</p>}
            <div className="adm-board-cards">
              {!col ? (
                <>
                  <div className="adm-board-skel"><Skeleton h={14} w="70%" /><Skeleton h={12} /><Skeleton h={12} w="40%" /></div>
                  <div className="adm-board-skel"><Skeleton h={14} w="55%" /><Skeleton h={12} /></div>
                </>
              ) : col.rows.length === 0 ? (
                <div className="adm-board-empty">{accepts ? "Drop here" : empty?.[status] ?? "Nothing here"}</div>
              ) : (
                col.rows.map(row => {
                  const moves = statuses.filter(s => s !== row.status && canMove(row.status, s));
                  return (
                    <article
                      key={row.id}
                      className={cx("adm-board-card", drag?.id === row.id && "is-lifted")}
                      draggable={moves.length > 0}
                      tabIndex={0}
                      aria-label={cardLabel(row)}
                      onDragStart={e => {
                        e.dataTransfer.effectAllowed = "move";
                        e.dataTransfer.setData("text/plain", row.id);
                        setDrag(row);
                      }}
                      onDragEnd={end}
                      onClick={() => onOpen(row)}
                      onKeyDown={e => {
                        if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                          e.preventDefault();
                          onOpen(row);
                        }
                      }}
                    >
                      {card(row)}
                      {moves.length > 0 && (
                        // Clicks in the menu (rendered elsewhere, but inside this in React's tree) don't open the card.
                        <div className="adm-board-move" onClick={e => e.stopPropagation()} onKeyDown={e => e.stopPropagation()}>
                          <Menu label="Move to" trigger={<Icon name="more" size={16} />}>
                            <MenuLabel>Move to</MenuLabel>
                            {moves.map(m => (
                              <MenuItem key={m} onSelect={() => onMove(row, m)}>{labels[m]?.label ?? m}</MenuItem>
                            ))}
                          </Menu>
                        </div>
                      )}
                    </article>
                  );
                })
              )}
              {col?.more && (
                <button type="button" className="adm-board-more" disabled={board.loadingMore === status} onClick={() => void board.more(status)}>
                  {board.loadingMore === status ? "Loading…" : `Show more (${(col.total - col.rows.length).toLocaleString("en")})`}
                </button>
              )}
            </div>
          </section>
        );
      })}
    </div>
    </div>
  );
}
