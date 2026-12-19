import type { PracticeFormat } from "./attempt.ts";

/** Scaffolds, not source excerpts or answer keys. Transfer prompts never name the target concept. */
export function practicePrompts(format: PracticeFormat, topic: string, objective: string, count: number): readonly string[] {
  const prompts: Record<PracticeFormat, readonly string[]> = {
    free_recall: [
      `Without looking, write the main ideas you remember about “${topic}”. Include one concrete example.`,
      "From memory, list the conditions or assumptions that matter. Explain what changes if one does not hold.",
      "Reconstruct a process, relationship, or example from this material. Mark the points you are least sure about.",
    ],
    self_explanation: [
      `Explain “${topic}” to a newcomer in your own words. Explain why it works, not just what to do.`,
      "Pick one non-obvious step or claim. Explain what justifies it and show the reasoning with a small example.",
      "Explain a common mistake a newcomer might make, why it is tempting, and how to correct it.",
    ],
    compare_contrast: [
      `Choose a related idea that is easy to confuse with “${topic}”. Compare their purpose, assumptions, and when to use each.`,
      "Give an example where one of your two ideas applies but the other does not. Explain the distinction.",
      "Describe a borderline case. What observation or test could tell you which idea is the better fit?",
    ],
    transfer: [
      "A teammate faces a problem in a setting unlike the examples you studied. Describe a plausible case, choose an approach without looking at your notes, and explain why it fits.",
      "Change one constraint in that case. Show how your response would change, and justify what you would keep the same.",
      "Imagine your approach produced a surprising result. Propose a way to diagnose what went wrong and a test of your revised approach.",
    ],
  };
  const selected = prompts[format].slice(0, count);
  // Keep the transfer prompt free of unit/goal cues. The attempt retains its source reference.
  if (format === "transfer") return selected;
  const end = objective.length > 200 && (objective.charCodeAt(199) & 0xfc00) === 0xd800 ? 199 : 200;
  const focus = objective.length > 200 ? `${objective.slice(0, end)}…` : objective;
  return selected.map((prompt, index) => index === 0 ? `${prompt} Practice objective: ${focus}` : prompt);
}

export const PRACTICE_FEEDBACK: Record<PracticeFormat, string> = {
  free_recall: "Self-check: reopen the source and mark important omissions, incorrect claims, and uncertain details. Try recalling the gaps again later.",
  self_explanation: "Self-check: verify each reasoning step against the source and test your example. Rewrite a step you could describe but not justify.",
  compare_contrast: "Self-check: verify the distinctions and test a case near the boundary. Correct any condition that would select the wrong idea.",
  transfer: "Self-check: test your proposed approach on the case, check its assumptions against the source, and note what additional evidence you need.",
};
