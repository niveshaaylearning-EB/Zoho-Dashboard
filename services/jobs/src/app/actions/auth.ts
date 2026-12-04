"use server";

import { redirect } from "next/navigation";
import { destroySession } from "@/lib/auth";
import { hubMode } from "@/lib/hub-auth";

export async function logout() {
  // Inside the Niveshaay app, signing out is done in the app itself (its top bar).
  if (hubMode()) redirect("/");
  await destroySession();
  redirect("/login");
}
