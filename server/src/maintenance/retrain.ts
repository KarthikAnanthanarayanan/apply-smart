import "../../../database/env.js";
import { closeDatabasePool } from "../shared/database.js";
import { retrainFromUsers } from "../matching/retrainFromUsers.js";

// Retrains the match model from real users' behaviour (matching/retrainFromUsers.ts) and, when the new weights pass its
// checks, saves them as a new version in match_models. The worker does this every night (recalibrate-matching); this
// runs it now: npm run retrain (APP_ENV=production npm run retrain for production).
const result = await retrainFromUsers().finally(() => closeDatabasePool());
console.log(result.outcome);
for (const line of result.details) console.log(`  ${line}`);
