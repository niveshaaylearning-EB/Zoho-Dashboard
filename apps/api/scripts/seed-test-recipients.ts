import { addTestRecipient } from "../src/services/testRecipientService.js";

const SEED = [
  { name: "Jay", email: "chaudharijay051@gmail.com", phone: "+919537407484" },
  { name: "Jay1", email: "jay.chaudhari@niveshaay.com", phone: "+919537407484" },
  { name: "Pari", email: "pari.patel@niveshaay.com", phone: "+919328515964" },
  { name: "Pari", email: "patelpari22185@gmail.com", phone: "+919328515964" },
  { name: "Naksh", email: "nakshatra.rathi@niveshaay.com", phone: "+917862046151" },
];

for (const r of SEED) {
  const created = await addTestRecipient(r);
  console.log(`${r.name} <${r.email}> -> ${created ? "added" : "FAILED"}`);
}
process.exit(0);
