"use client";

import { useMemo, useOptimistic, useState, useSyncExternalStore, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { BellRing, CalendarDays, ChevronLeft, ChevronRight, Columns3, List, Plus } from "lucide-react";
import { toast } from "sonner";
import { fmtDate, fmtDateTime, fmtDayMonth } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { APPLICATION_STAGES } from "@/lib/defaults-data";
import { cn } from "@/lib/utils";
import { moveApplication } from "@/app/actions/applications";
import { ApplicationDialog, type AppRow } from "./application-dialog";

type View = "board" | "list" | "calendar";

export function Tracker({ apps, resumes }: { apps: AppRow[]; resumes: { id: number; name: string }[] }) {
  const router = useRouter();
  const sp = useSearchParams();
  const [view, setView] = useState<View>((sp.get("view") as View) || "board");
  // Store the id, not the row, so the open dialog shows fresh data (e.g. a just-added interview) after refresh.
  const [editingId, setEditingId] = useState<number | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [, start] = useTransition();
  const [optimistic, applyMove] = useOptimistic(apps, (state, m: { id: number; stage: string; sortOrder: number }) =>
    state.map((a) => (a.id === m.id ? { ...a, stage: m.stage, sortOrder: m.sortOrder } : a)),
  );

  // Deep link: /tracker?app=123 opens that application (adjusting state when the URL changes, during render).
  const appParam = sp.get("app");
  const [seenParam, setSeenParam] = useState<string | null>(null);
  if (appParam !== seenParam) {
    setSeenParam(appParam);
    const id = Number(appParam);
    if (id && apps.some((x) => x.id === id)) {
      setEditingId(id);
      setDialogOpen(true);
    }
  }
  const editing = editingId != null ? (optimistic.find((a) => a.id === editingId) ?? null) : null;
  const openApp = (a: AppRow) => {
    setEditingId(a.id);
    setDialogOpen(true);
  };

  const onMove = (id: number, stage: string) => {
    const sortOrder = Date.now();
    start(async () => {
      applyMove({ id, stage, sortOrder });
      const res = await moveApplication(id, stage, sortOrder);
      if (!res.ok) toast.error(res.error);
      router.refresh();
    });
  };

  const due = apps.filter((a) => a.nextFollowUpAt && new Date(a.nextFollowUpAt) <= new Date() && !["offer", "rejected", "on_hold"].includes(a.stage));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-lg border p-0.5" role="tablist" aria-label="Tracker view">
          {(
            [
              ["board", "Board", Columns3],
              ["list", "List", List],
              ["calendar", "Calendar", CalendarDays],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              role="tab"
              aria-selected={view === k}
              onClick={() => setView(k)}
              className={cn("flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs", view === k ? "bg-muted font-medium" : "text-muted-foreground hover:text-foreground")}
            >
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>
        {due.length > 0 && (
          <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-1 text-xs">
            <BellRing className="size-3.5 text-amber-600" /> {due.length} follow-up{due.length > 1 ? "s" : ""} due
          </span>
        )}
        <Button
          size="sm"
          className="ml-auto"
          onClick={() => {
            setEditingId(null);
            setDialogOpen(true);
          }}
        >
          <Plus /> Add application
        </Button>
      </div>

      {view === "board" && (
        <Board apps={optimistic} onMove={onMove} onOpen={openApp} />
      )}
      {view === "list" && (
        <ListView apps={optimistic} onOpen={openApp} />
      )}
      {view === "calendar" && (
        <CalendarView apps={optimistic} onOpen={openApp} />
      )}

      <ApplicationDialog
        app={editing}
        open={dialogOpen}
        resumes={resumes}
        onOpenChange={(o) => {
          setDialogOpen(o);
          if (!o && sp.get("app")) router.replace("/tracker");
        }}
      />
    </div>
  );
}

/* --------------------------------- Board --------------------------------- */

function Board({ apps, onMove, onOpen }: { apps: AppRow[]; onMove: (id: number, stage: string) => void; onOpen: (a: AppRow) => void }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(KeyboardSensor));
  const [activeId, setActiveId] = useState<number | null>(null);
  const byStage = useMemo(() => {
    const m: Record<string, AppRow[]> = {};
    for (const s of APPLICATION_STAGES) m[s.key] = [];
    for (const a of apps) (m[a.stage] ??= []).push(a);
    for (const k of Object.keys(m)) m[k].sort((x, y) => y.sortOrder - x.sortOrder);
    return m;
  }, [apps]);
  const active = apps.find((a) => a.id === activeId) ?? null;

  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    const id = Number(e.active.id);
    const stage = e.over?.id ? String(e.over.id) : null;
    const app = apps.find((a) => a.id === id);
    if (stage && app && app.stage !== stage) onMove(id, stage);
  };

  return (
    <DndContext sensors={sensors} onDragStart={(e) => setActiveId(Number(e.active.id))} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
      <div className="flex gap-3 overflow-x-auto pb-3">
        {APPLICATION_STAGES.map((s) => (
          <Column key={s.key} stage={s.key} label={s.label} items={byStage[s.key] ?? []} onOpen={onOpen} />
        ))}
      </div>
      <DragOverlay>{active ? <CardBody a={active} dragging /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ stage, label, items, onOpen }: { stage: string; label: string; items: AppRow[]; onOpen: (a: AppRow) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: stage });
  return (
    <section ref={setNodeRef} aria-label={label} className={cn("flex w-64 shrink-0 flex-col rounded-lg border bg-muted/30 transition-colors", isOver && "border-primary bg-primary/5")}>
      <header className="flex items-center justify-between px-2.5 py-2 text-xs font-medium">
        <span>{label}</span>
        <span className="rounded bg-muted px-1.5 text-muted-foreground tabular">{items.length}</span>
      </header>
      <div className="flex min-h-24 flex-1 flex-col gap-2 px-2 pb-2">
        {items.map((a) => (
          <DraggableCard key={a.id} a={a} onOpen={onOpen} />
        ))}
        {!items.length && <p className="py-4 text-center text-[11px] text-muted-foreground">Drop here</p>}
      </div>
    </section>
  );
}

function DraggableCard({ a, onOpen }: { a: AppRow; onOpen: (a: AppRow) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: a.id });
  return (
    <div
      ref={setNodeRef}
      {...listeners}
      {...attributes}
      onClick={() => onOpen(a)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen(a);
        listeners?.onKeyDown?.(e);
      }}
      className={cn("cursor-grab touch-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", isDragging && "opacity-40")}
      aria-roledescription="Draggable application. Press space to pick up, arrows to move between stages, space to drop. Enter opens details."
    >
      <CardBody a={a} />
    </div>
  );
}

function CardBody({ a, dragging }: { a: AppRow; dragging?: boolean }) {
  const followUpDue = a.nextFollowUpAt && new Date(a.nextFollowUpAt) <= new Date();
  const nextInterview = a.interviews.filter((i) => new Date(i.scheduledAt) > new Date()).sort((x, y) => +new Date(x.scheduledAt) - +new Date(y.scheduledAt))[0];
  return (
    <div className={cn("rounded-md border bg-card p-2.5 text-xs shadow-xs", dragging && "rotate-1 shadow-lg")}>
      <div className="font-medium leading-snug">{a.position}</div>
      <div className="mt-0.5 text-muted-foreground">{a.companyName}</div>
      <div className="mt-1.5 flex flex-wrap gap-1">
        {a.score != null && <span className="rounded bg-muted px-1.5 tabular">{a.score}%</span>}
        {a.appliedAt && <span className="rounded bg-muted px-1.5">Applied {fmtDayMonth(a.appliedAt)}</span>}
        {nextInterview && <span className="rounded bg-primary/10 px-1.5">Interview {fmtDayMonth(nextInterview.scheduledAt)}</span>}
        {a.nextFollowUpAt && (
          <span className={cn("rounded px-1.5", followUpDue ? "bg-amber-500/15 font-medium" : "bg-muted")}>
            {followUpDue ? "Follow up now" : `Follow up ${fmtDayMonth(a.nextFollowUpAt)}`}
          </span>
        )}
      </div>
    </div>
  );
}

/* ---------------------------------- List ---------------------------------- */

function ListView({ apps, onOpen }: { apps: AppRow[]; onOpen: (a: AppRow) => void }) {
  const label = Object.fromEntries(APPLICATION_STAGES.map((s) => [s.key, s.label]));
  if (!apps.length) return <p className="rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground">No applications yet.</p>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            {["Company", "Position", "Stage", "Applied", "Source", "Recruiter", "Next follow-up", "Interview", "Salary offered", "Resume"].map((h) => (
              <th key={h} className="px-3 py-2 font-medium whitespace-nowrap">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {[...apps]
            .sort((x, y) => y.sortOrder - x.sortOrder)
            .map((a) => {
              const next = a.interviews.filter((i) => new Date(i.scheduledAt) > new Date()).sort((x, y) => +new Date(x.scheduledAt) - +new Date(y.scheduledAt))[0];
              return (
                <tr key={a.id} className="cursor-pointer hover:bg-muted/40" onClick={() => onOpen(a)}>
                  <td className="px-3 py-2 font-medium">{a.companyName}</td>
                  <td className="px-3 py-2">{a.position}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{label[a.stage] ?? a.stage}</td>
                  <td className="px-3 py-2 text-xs whitespace-nowrap">{fmtDate(a.appliedAt)}</td>
                  <td className="px-3 py-2 text-xs">{a.source ?? "—"}</td>
                  <td className="px-3 py-2 text-xs">{[a.recruiterName, a.recruiterEmail, a.recruiterPhone].filter(Boolean).join(" · ") || "—"}</td>
                  <td className="px-3 py-2 text-xs whitespace-nowrap">{fmtDate(a.nextFollowUpAt)}</td>
                  <td className="px-3 py-2 text-xs whitespace-nowrap">{fmtDateTime(next?.scheduledAt)}</td>
                  <td className="px-3 py-2 text-xs">{a.salaryOffered ?? "—"}</td>
                  <td className="px-3 py-2 text-xs">{a.resumeVersion ?? "—"}</td>
                </tr>
              );
            })}
        </tbody>
      </table>
    </div>
  );
}

/* -------------------------------- Calendar -------------------------------- */

function CalendarView({ apps, onOpen }: { apps: AppRow[]; onOpen: (a: AppRow) => void }) {
  const [cursor, setCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const events = useMemo(() => {
    const out: { date: Date; label: string; kind: "interview" | "followup"; app: AppRow }[] = [];
    for (const a of apps) {
      for (const i of a.interviews) out.push({ date: new Date(i.scheduledAt), label: `${i.round}: ${a.companyName}`, kind: "interview", app: a });
      if (a.nextFollowUpAt && !["offer", "rejected"].includes(a.stage)) out.push({ date: new Date(a.nextFollowUpAt), label: `Follow up: ${a.companyName}`, kind: "followup", app: a });
    }
    return out;
  }, [apps]);
  // The month grid depends on the viewer's local date, so it renders only in the browser.
  const isClient = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  if (!isClient) return <div className="h-96 animate-pulse rounded-lg border bg-muted/30" aria-busy="true" />;
  const start = new Date(cursor);
  start.setDate(1 - ((start.getDay() + 6) % 7)); // Monday-first grid
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const sameDay = (a: Date, b: Date) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  const today = new Date();
  const upcoming = events.filter((e) => e.date >= new Date(today.getFullYear(), today.getMonth(), today.getDate())).sort((a, b) => +a.date - +b.date);

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_280px]">
      <div className="rounded-lg border">
        <div className="flex items-center justify-between border-b px-3 py-2">
          <Button variant="ghost" size="icon-sm" aria-label="Previous month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() - 1, 1))}>
            <ChevronLeft />
          </Button>
          <div className="text-sm font-medium">{cursor.toLocaleDateString("en-IN", { month: "long", year: "numeric" })}</div>
          <Button variant="ghost" size="icon-sm" aria-label="Next month" onClick={() => setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + 1, 1))}>
            <ChevronRight />
          </Button>
        </div>
        <div className="grid grid-cols-7 border-b text-center text-[11px] text-muted-foreground">
          {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
            <div key={d} className="py-1">
              {d}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((d) => {
            const evs = events.filter((e) => sameDay(e.date, d));
            return (
              <div key={d.toISOString()} className={cn("min-h-20 border-r border-b p-1 text-[11px] [&:nth-child(7n)]:border-r-0", d.getMonth() !== cursor.getMonth() && "bg-muted/30 text-muted-foreground")}>
                <div className={cn("mb-0.5 inline-flex size-5 items-center justify-center rounded-full", sameDay(d, today) && "bg-primary text-primary-foreground")}>{d.getDate()}</div>
                {evs.map((e, i) => (
                  <button
                    key={i}
                    onClick={() => onOpen(e.app)}
                    className={cn("mb-0.5 block w-full truncate rounded px-1 text-left", e.kind === "interview" ? "bg-primary/10" : "bg-amber-500/15")}
                    title={e.label}
                  >
                    {e.kind === "interview" && e.date.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" }) + " "}
                    {e.label}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
      <div className="rounded-lg border p-3">
        <h3 className="mb-2 text-sm font-medium">Upcoming</h3>
        {upcoming.length ? (
          <ul className="space-y-2 text-xs">
            {upcoming.slice(0, 15).map((e, i) => (
              <li key={i}>
                <button onClick={() => onOpen(e.app)} className="text-left hover:underline">
                  <div className="font-medium">{e.label}</div>
                  <div className="text-muted-foreground">
                    {e.date.toLocaleString("en-IN", e.kind === "interview" ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" })} · {e.kind === "interview" ? "Interview" : "Follow-up"}
                  </div>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">No upcoming interviews or follow-ups.</p>
        )}
      </div>
    </div>
  );
}
