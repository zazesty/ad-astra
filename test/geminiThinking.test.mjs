/**
 * Run after npm run build: node test/geminiThinking.test.mjs
 */
import { geminiHonorsThinking, geminiRequestsPriority, wireReasoningEffort } from "../build/geminiCore.js";

let pass = 0, fail = 0;
function check(name, cond) {
  if (cond) { pass++; console.log("  ✓", name); }
  else { fail++; console.log("  ✗", name); }
}

check("flash-latest thinks", geminiHonorsThinking("~google/gemini-flash-latest"));
check("direct flash-latest thinks", geminiHonorsThinking("gemini-flash-latest"));
check("argon thinks", geminiHonorsThinking("google/gemini-4-argon"));
check("direct argon thinks", geminiHonorsThinking("gemini-4-argon"));
check("neon thinks", geminiHonorsThinking("google/gemini-4-neon"));
check("direct neon thinks", geminiHonorsThinking("gemini-4-neon"));
check("neon omitted effort is low", wireReasoningEffort("google/gemini-4-neon", undefined) === "low");
check("neon null effort is omitted", wireReasoningEffort("google/gemini-4-neon", null) === undefined);
check("neon token omitted effort is low", wireReasoningEffort("neon", undefined) === "low");
check("3.8 flash thinks", geminiHonorsThinking("gemini-3.8-flash"));
check("helium thinks", geminiHonorsThinking("gemini-helium"));
check("or helium thinks", geminiHonorsThinking("google/gemini-helium"));
check("hydrogen thinks", geminiHonorsThinking("gemini-4-hydrogen"));
check("or hydrogen thinks", geminiHonorsThinking("google/gemini-4-hydrogen"));
check("pro-latest thinks", geminiHonorsThinking("gemini-pro-latest"));
check("flash-lite does not", !geminiHonorsThinking("google/gemini-3.5-flash-lite"));
check("2.5 flash does not", !geminiHonorsThinking("gemini-2.5-flash"));
check("sonnet is not gemini thinking", !geminiHonorsThinking("~anthropic/claude-sonnet-latest"));

check("flash does not ask priority", !geminiRequestsPriority("~google/gemini-flash-latest"));
check("3.8 flash does not ask priority", !geminiRequestsPriority("gemini-3.8-flash"));
check("helium does not ask priority", !geminiRequestsPriority("gemini-helium"));
check("or helium does not ask priority", !geminiRequestsPriority("google/gemini-helium"));
check("helium explicit medium effort honored", wireReasoningEffort("google/gemini-helium", "medium") === "medium");
check("hydrogen does not ask priority", !geminiRequestsPriority("gemini-4-hydrogen"));
check("or hydrogen does not ask priority", !geminiRequestsPriority("google/gemini-4-hydrogen"));
check("hydrogen explicit medium effort honored", wireReasoningEffort("google/gemini-4-hydrogen", "medium") === "medium");
check("flash-lite does not ask priority", !geminiRequestsPriority("google/gemini-3.5-flash-lite"));
check("direct flash-lite does not ask priority", !geminiRequestsPriority("gemini-3.5-flash-lite"));
check("argon no longer asks priority (deprecated)", !geminiRequestsPriority("google/gemini-4-argon"));
check("direct argon no longer asks priority", !geminiRequestsPriority("gemini-4-argon"));
check("neon does not ask priority", !geminiRequestsPriority("google/gemini-4-neon"));
check("direct neon does not ask priority", !geminiRequestsPriority("gemini-4-neon"));
check("pro no longer asks priority (deprecated)", !geminiRequestsPriority("~google/gemini-pro-latest"));
check("sol is not gemini priority", !geminiRequestsPriority("~openai/gpt-sol-latest"));

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
