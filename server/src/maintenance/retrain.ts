import "../../../database/env.js";
import { closeDatabasePool } from "../shared/database.js";
import { retrainFromUsers } from "../matching/retrainFromUsers.js";

// Retrains the match model from real users' behaviour (matching/retrainFromUsers.ts) and, when the new weights pass its
// checks, writes them into matching/matchFormula.ts. Run weekly by .github/workflows/retrain.yml, which commits the file
// when it changed; by hand: APP_ENV=production npm run retrain.
const result = await retrainFromUsers().finally(() => closeDatabasePool());
console.log(result.outcome);
for (const line of result.details) console.log(`  ${line}`);
