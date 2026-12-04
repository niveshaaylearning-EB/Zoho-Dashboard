import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { isAuthenticated } from "@/lib/auth";
import { markdownToDocx } from "@/lib/docx-export";

export const dynamic = "force-dynamic";

const safeName = (s: string) => s.replace(/[^\w\- ]+/g, "").replace(/\s+/g, "-").slice(0, 80) || "document";

export async function GET(req: Request, ctx: RouteContext<"/api/documents/[id]">) {
  if (!(await isAuthenticated())) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const db = await getDb();
  const [doc] = await db.select().from(schema.generatedDocuments).where(eq(schema.generatedDocuments.id, Number(id)));
  if (!doc) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const format = new URL(req.url).searchParams.get("format") ?? "docx";
  // The "Notes for you" section is guidance for the candidate, not part of the resume.
  const body = doc.content.split(/\n---+\n+##\s*Notes for you/i)[0].trim();
  if (format === "md" || format === "txt") {
    return new NextResponse(body, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${safeName(doc.title)}.${format}"` },
    });
  }
  const buf = await markdownToDocx(body);
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${safeName(doc.title)}.docx"`,
    },
  });
}
