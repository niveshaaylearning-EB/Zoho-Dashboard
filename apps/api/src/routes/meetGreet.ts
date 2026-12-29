import { Router, type Request } from "express";
import { z } from "zod";
import { desc, eq } from "drizzle-orm";
import { db, meetGreetEvents } from "@crm/db";
import { asyncHandler, HttpError } from "../lib/asyncHandler.js";
import { requireAuth, requirePermission } from "../middleware/auth.js";
import { logAudit } from "../services/jobService.js";

/**
 * Meet & Greet section: our client meet-and-greet events. Mounted behind login and the MEET_GREET
 * section (app.ts). Anyone with the section can read the list; adding, changing or deleting an
 * event needs "edit", and every change is audit-logged.
 */
export const meetGreetRouter = Router();
meetGreetRouter.use(requireAuth);

export const MEET_GREET_STATUSES = ["PLANNED", "COMPLETED", "CANCELLED"] as const;

const count = z.number().int().min(0).max(1_000_000).nullable().optional();
const eventSchema = z.object({
  name: z.string().trim().min(1, "Give the event a name").max(200),
  city: z.string().trim().min(1, "Give the city").max(100),
  venue: z.string().trim().max(300).nullable().optional(),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the event date"),
  status: z.enum(MEET_GREET_STATUSES),
  registrations: count,
  attendees: count,
  leads: count,
  conversions: count,
  costs: z
    .array(z.object({ label: z.string().trim().min(1).max(100), amount: z.number().min(0).max(100_000_000) }))
    .max(30),
  hosts: z.string().trim().max(500).nullable().optional(),
  notes: z.string().trim().max(5000).nullable().optional(),
});

const idSchema = z.string().uuid();
const who = (req: Request) => req.user?.name || req.user?.email || "";
const blankToNull = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);

function valuesOf(body: z.infer<typeof eventSchema>) {
  const day = new Date(`${body.eventDate}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== body.eventDate) {
    throw new HttpError(400, "Pick a real event date");
  }
  return {
    name: body.name,
    city: body.city,
    venue: blankToNull(body.venue),
    eventDate: body.eventDate,
    status: body.status,
    registrations: body.registrations ?? null,
    attendees: body.attendees ?? null,
    leads: body.leads ?? null,
    conversions: body.conversions ?? null,
    // Rupees, to the paisa; empty lines dropped.
    costs: body.costs.filter((c) => c.amount > 0).map((c) => ({ label: c.label, amount: Math.round(c.amount * 100) / 100 })),
    hosts: blankToNull(body.hosts),
    notes: blankToNull(body.notes),
  };
}

meetGreetRouter.get(
  "/",
  asyncHandler(async (_req, res) => {
    const events = await db.select().from(meetGreetEvents).orderBy(desc(meetGreetEvents.eventDate), desc(meetGreetEvents.createdAt));
    res.json({ events });
  }),
);

meetGreetRouter.post(
  "/",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const values = valuesOf(eventSchema.parse(req.body));
    const [event] = await db
      .insert(meetGreetEvents)
      .values({ ...values, createdBy: who(req), updatedBy: who(req) })
      .returning();
    await logAudit({ userId: req.user?.id, action: "meet_greet.create", entityType: "meet_greet_event", entityId: event!.id, details: { name: values.name } });
    res.status(201).json({ event });
  }),
);

meetGreetRouter.put(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const values = valuesOf(eventSchema.parse(req.body));
    const [event] = await db
      .update(meetGreetEvents)
      .set({ ...values, updatedBy: who(req), updatedAt: new Date() })
      .where(eq(meetGreetEvents.id, id))
      .returning();
    if (!event) throw new HttpError(404, "That event no longer exists");
    await logAudit({ userId: req.user?.id, action: "meet_greet.update", entityType: "meet_greet_event", entityId: id, details: { name: values.name } });
    res.json({ event });
  }),
);

meetGreetRouter.delete(
  "/:id",
  requirePermission("edit"),
  asyncHandler(async (req, res) => {
    const id = idSchema.parse(req.params.id);
    const [event] = await db.delete(meetGreetEvents).where(eq(meetGreetEvents.id, id)).returning({ id: meetGreetEvents.id, name: meetGreetEvents.name });
    if (!event) throw new HttpError(404, "That event no longer exists");
    await logAudit({ userId: req.user?.id, action: "meet_greet.delete", entityType: "meet_greet_event", entityId: id, details: { name: event.name } });
    res.json({ deleted: true });
  }),
);
