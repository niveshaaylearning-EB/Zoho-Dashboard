import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isAuthenticated } from "@/lib/auth";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, ctx: RouteContext<"/api/resumes/[id]/file">) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const db = await getDb();
  const [r] = await db.select().from(schema.resumes).where(eq(schema.resumes.id, Number(id)));
  if (!r?.fileData) return NextResponse.json({ error: "Not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(r.fileData), {
    headers: {
      "Content-Type": r.mimeType || "application/octet-stream",
      "Content-Disposition": `attachment; filename="${(r.fileName ?? "resume").replace(/"/g, "")}"`,
    },
  });
}
