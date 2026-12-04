import type { MemeTemplate, Observation, SearchResult } from "../types";
import { mimicAdvice } from "../vision/matcher";

/**
 * A3-facing explanation/recommendation contract. Until A3 lands, this adapter
 * uses the real matcher reasons and one-action advice from the current
 * detector observations. A3 can override the factory without changing app.ts.
 */
export interface ExplanationPort {
  resultReason(result: SearchResult): string;
  advice(template: MemeTemplate, observation: Observation, panelIndex?: number): string;
  stepState(step: number, total: number, label: string): string;
  duoState(a: number, b: number): string;
}

class MatcherExplanationAdapter implements ExplanationPort {
  resultReason(result: SearchResult): string {
    return result.reason || "Байрлал ойролцоо байна.";
  }

  advice(template: MemeTemplate, observation: Observation, panelIndex?: number): string {
    const text =
      panelIndex === undefined || !template.panels[panelIndex]
        ? mimicAdvice(template, observation)
        : mimicAdvice(
            {
              ...template,
              panels: [template.panels[panelIndex]],
            },
            observation,
          );
    // The product promise is one corrective movement, not a generic "good".
    if (/^Сайн байна/.test(text)) return this.fallbackMovement(template);
    return text;
  }

  private fallbackMovement(template: MemeTemplate): string {
    if (template.categories.includes("full_body")) {
      return "Хөлөө мөрний өргөнөөр тавиад, өвдгөө бага зэрэг нугалаад байрлалаа тогтвортой бариарай.";
    }
    if (template.categories.includes("hand_face")) {
      return "Гараа нүүрнийхээ хажууд байлгаад, алгаа камерт бүтнээр харуулаарай.";
    }
    if (template.categories.includes("head")) {
      return "Толгойгоо шулуун бариад, инээмсэглэлээ мемитэй ижил түвшинд бариарай.";
    }
    return "Мөрөө тэгш бариад, гараа мемитэй ижил өндөрт бариарай.";
  }

  stepState(step: number, total: number, label: string): string {
    return `${step + 1}/${total} · ${label}`;
  }

  duoState(a: number, b: number): string {
    return `Тоглогч 1: ${a}/100 · Тоглогч 2: ${b}/100`;
  }
}

declare global {
  interface Window {
    /** Optional A3 hook. It must implement ExplanationPort. */
    __memeMirrorExplanationFactory?: () => ExplanationPort;
  }
}

export function createExplanationPort(): ExplanationPort {
  if (typeof window !== "undefined" && typeof window.__memeMirrorExplanationFactory === "function") {
    return window.__memeMirrorExplanationFactory();
  }
  return new MatcherExplanationAdapter();
}
