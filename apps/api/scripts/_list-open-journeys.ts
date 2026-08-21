import { getOpenJourneys } from "../src/integrations/zoho/journeysClient.js";

const journeys = await getOpenJourneys();
console.log(`found ${journeys.length} open-trigger journey(s)`);
for (const j of journeys) {
  console.log(`- ${j.journeyName} | journeyKey=${j.journeyKey} | triggerKey=${j.triggerKey}`);
}
