import { DISPLAY_GATE } from "../config";
import type {
  FaceBox,
  MemeTemplate,
  Observation,
  PersonObservation,
  PersonRelation,
  RawObservation,
  SignalKey,
  TemplateSignalSet,
} from "../types";
import { extractObservation } from "./features";
import { describePersonRelations, panelEligible, scorePanel } from "./matcher";
import { PersonTracker } from "./personTracker";

/**
 * Two-person scene layer.
 *
 * The single-person `Observation` is still the source of truth for each body;
 * this module only groups the detector's anonymous `PersonObservation` entries
 * into a scene, adds short-lived track IDs and computes inter-person geometry.
 * It stores no identity, no names and no embeddings. Every relation number is
 * an approximation from visible landmarks in one frame.
 */

export type SceneSide = "left" | "right" | "same";

export interface ScenePerson extends PersonObservation {
  /** Apparent shoulder width (or face width fallback), normalized to the frame. */
  scale: number;
}

export interface SceneRelation extends PersonRelation {
  /** Normalized center offset from `from` to `to`. */
  dx: number;
  dy: number;
  /** Where `to` is in the image relative to `from`. */
  side: SceneSide;
  /** Where `from` is in the image relative to `to`. */
  ownSide: SceneSide;
  /** to.scale / from.scale. */
  relativeSize: number;
  /** True when at least one hand landmark exists for the pointing estimate. */
  pointingAvailable: boolean;
  /** True when a face exists for the facing estimate. */
  facingAvailable: boolean;
}

export interface SceneObservation {
  capturedAt: number;
  aspect: number;
  persons: ScenePerson[];
  relations: SceneRelation[];
  /** Where the per-person split came from. */
  source: "shared-people" | "single-fallback";
}

function centerOfBox(box: FaceBox): { x: number; y: number } {
  return { x: box.x + box.w / 2, y: box.y + box.h / 2 };
}

function bodyBoxOf(observation: Observation): FaceBox | null {
  const points = observation.raw.poses[0]?.points;
  if (!points?.length) return null;
  let minX = 1;
  let minY = 1;
  let maxX = 0;
  let maxY = 0;
  let any = false;
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.visibility !== undefined && p.visibility < 0.25) continue;
    any = true;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
    maxX = Math.max(maxX, p.x);
    maxY = Math.max(maxY, p.y);
  }
  if (!any || maxX <= minX || maxY <= minY) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** Shoulder width in aspect-corrected normalized units, face width fallback. */
function scaleOf(person: PersonObservation, aspect: number): number {
  const pose = person.observation.raw.poses[0];
  const s11 = pose?.points[11];
  const s12 = pose?.points[12];
  if (
    s11 &&
    s12 &&
    (s11.visibility === undefined || s11.visibility >= 0.25) &&
    (s12.visibility === undefined || s12.visibility >= 0.25)
  ) {
    return Math.max(1e-6, Math.hypot((s11.x - s12.x) * aspect, s11.y - s12.y));
  }
  if (person.faceBox) return Math.max(1e-6, person.faceBox.w * aspect);
  const body = person.bodyBox ?? bodyBoxOf(person.observation);
  if (body) return Math.max(1e-6, body.w * aspect);
  return 0.2;
}

function fallbackPerson(observation: Observation): PersonObservation {
  const faceBox = observation.faceBox;
  const pose = observation.raw.poses[0] ?? null;
  const shoulders =
    pose?.points[11] && pose?.points[12]
      ? {
          x: (pose.points[11].x + pose.points[12].x) / 2,
          y: (pose.points[11].y + pose.points[12].y) / 2,
        }
      : null;
  const center = faceBox ? centerOfBox(faceBox) : shoulders ?? { x: 0.5, y: 0.5 };
  return {
    id: "local-0",
    faceIndex: observation.facePresent ? 0 : null,
    handIndices: observation.raw.hands.map((_, i) => i),
    poseIndex: pose ? 0 : null,
    faceBox,
    bodyBox: bodyBoxOf(observation),
    center,
    observation,
  };
}

function sideOf(fromX: number, toX: number): SceneSide {
  if (Math.abs(toX - fromX) < 0.015) return "same";
  return toX < fromX ? "left" : "right";
}

function flipSide(side: SceneSide): SceneSide {
  if (side === "left") return "right";
  if (side === "right") return "left";
  return "same";
}

/** Build a scene from the shared per-person split (or a one-person fallback). */
export function sceneFromPeople(
  people: PersonObservation[],
  aspect: number,
  capturedAt: number,
  source: SceneObservation["source"] = "shared-people",
): SceneObservation {
  const persons: ScenePerson[] = people.map((person) => ({
    ...person,
    scale: scaleOf(person, aspect),
  }));
  const shared = describePersonRelations(persons);
  const byId = new Map(persons.map((person) => [person.id, person]));
  const relations: SceneRelation[] = shared.map((relation) => {
    const from = byId.get(relation.from);
    const to = byId.get(relation.to);
    const centerFrom = from?.center ?? { x: 0.5, y: 0.5 };
    const centerTo = to?.center ?? { x: 0.5, y: 0.5 };
    const side = sideOf(centerFrom.x, centerTo.x);
    return {
      ...relation,
      dx: (centerTo.x - centerFrom.x) * aspect,
      dy: centerTo.y - centerFrom.y,
      side,
      ownSide: flipSide(side),
      relativeSize: (to?.scale ?? 1) / Math.max(1e-6, from?.scale ?? 1),
      pointingAvailable: (from?.observation.raw.hands.length ?? 0) > 0,
      facingAvailable: (from?.observation.raw.faces.length ?? 0) > 0,
    };
  });
  return { capturedAt, aspect, persons, relations, source };
}

/**
 * Extract a scene from raw detector output. The shared extractor already
 * splits faces/hands/poses per person, so this is only a safe adapter; old
 * fixtures without `people` fall back to the single visible person.
 */
export function extractSceneObservation(
  raw: RawObservation,
  aspect: number,
  capturedAt = 0,
): SceneObservation {
  const observation = extractObservation(raw, aspect, capturedAt);
  return createSceneObservation(observation);
}

export function createSceneObservation(observation: Observation): SceneObservation {
  const people = observation.people;
  if (Array.isArray(people) && people.length) {
    return sceneFromPeople(people, observation.aspect, observation.capturedAt, "shared-people");
  }
  return sceneFromPeople([fallbackPerson(observation)], observation.aspect, observation.capturedAt, "single-fallback");
}

/** Normalized relation lookup, returns undefined for a missing pair. */
export function relationBetween(scene: SceneObservation, fromId: string, toId: string): SceneRelation | undefined {
  return scene.relations.find((relation) => relation.from === fromId && relation.to === toId);
}

/**
 * Stateful wrapper that keeps anonymous track IDs stable across frames. The
 * underlying tracker uses only center distance and apparent size.
 */
export class SceneTracker {
  private tracker: PersonTracker<ScenePerson>;

  constructor(options: { aspect?: number; maxCenterDistance?: number; maxMisses?: number } = {}) {
    this.tracker = new PersonTracker<ScenePerson>({
      aspect: options.aspect,
      maxCenterDistance: options.maxCenterDistance,
      maxMisses: options.maxMisses,
    });
  }

  reset(): void {
    this.tracker.reset();
  }

  update(observation: Observation, now = observation.capturedAt): SceneObservation {
    const scene = createSceneObservation(observation);
    const tracks = this.tracker.update(scene.persons, now, scene.persons.length > 0);
    const persons: ScenePerson[] = tracks.map((track) => ({ ...track.detection, id: track.id }));
    return sceneFromPeople(persons, scene.aspect, now, scene.source);
  }

  updateRaw(raw: RawObservation, aspect: number, now: number): SceneObservation {
    return this.update(extractObservation(raw, aspect, now), now);
  }
}

/* ------------------------------------------------------------------ */
/* Two-role scene templates and assignment                             */
/* ------------------------------------------------------------------ */

/**
 * Role-level relationship expectations. `sideOfOther` is the role's own side
 * relative to the other role in image space (not anatomical identity).
 */
export interface SceneRoleConstraint {
  sideOfOther?: Exclude<SceneSide, "same">;
  /** Normalized center distance range, in average shoulder widths. */
  distance?: { min?: number; max?: number };
  /** Minimum 0..1 pointing approximation toward the other person. */
  minPointing?: number;
  /** Minimum 0..1 facing approximation toward the other person. */
  minFacing?: number;
}

export interface SceneRole {
  id: string;
  label: string;
  panelIndex: number;
  features: TemplateSignalSet;
  constraint?: SceneRoleConstraint;
}

export interface SceneTemplate {
  id: string;
  name: string;
  roles: [SceneRole, SceneRole];
  /** Compare the mirrored camera orientation as well. Default true. */
  allowMirror?: boolean;
  /** Minimum combined score. Defaults to the catalog display gate. */
  minScore?: number;
}

export interface SceneRoleAssignment {
  roleId: string;
  personId: string;
  panelIndex: number;
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  missingRequired: SignalKey[];
}

export interface SceneConstraintScore {
  roleId: string;
  toRoleId: string;
  key: "sideOfOther" | "distance" | "pointing" | "facing";
  observed: number | string;
  expected: number | string;
  similarity: number;
  available: boolean;
}

export interface SceneMatch {
  template: SceneTemplate;
  assignments: SceneRoleAssignment[];
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  /** A global camera-mirror interpretation was better. */
  mirrored: boolean;
  relationCoverage: number;
  constraints: SceneConstraintScore[];
  eligible: boolean;
}

function rangeSimilarity(value: number, min: number | undefined, max: number | undefined): number {
  if (min !== undefined && value < min) return clamp01(1 - (min - value) / Math.max(0.35, min * 0.5));
  if (max !== undefined && value > max) return clamp01(1 - (value - max) / Math.max(0.35, max * 0.5));
  return 1;
}

function minMetricSimilarity(value: number, min: number): number {
  return clamp01(1 - Math.max(0, min - value) / 0.5);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function constraintScores(
  role: SceneRole,
  toRole: SceneRole,
  relation: SceneRelation | undefined,
  mirrored: boolean,
): { scores: SceneConstraintScore[]; weight: number; satisfied: boolean } {
  const constraint = role.constraint;
  if (!constraint) return { scores: [], weight: 0, satisfied: true };
  if (!relation) {
    const scores: SceneConstraintScore[] = [];
    if (constraint.sideOfOther) {
      scores.push({
        roleId: role.id,
        toRoleId: toRole.id,
        key: "sideOfOther",
        observed: "missing",
        expected: constraint.sideOfOther,
        similarity: 0,
        available: false,
      });
    }
    return { scores, weight: 1, satisfied: false };
  }

  const scores: SceneConstraintScore[] = [];
  let weight = 0;
  let similaritySum = 0;
  let satisfied = true;

  if (constraint.sideOfOther) {
    const expected = mirrored ? flipSide(constraint.sideOfOther) : constraint.sideOfOther;
    const similarity = relation.ownSide === expected ? 1 : 0;
    scores.push({
      roleId: role.id,
      toRoleId: toRole.id,
      key: "sideOfOther",
      observed: relation.ownSide,
      expected,
      similarity,
      available: true,
    });
    weight += 1.5;
    similaritySum += similarity * 1.5;
    if (similarity < 0.5) satisfied = false;
  }

  if (constraint.distance) {
    const similarity = rangeSimilarity(relation.distance, constraint.distance.min, constraint.distance.max);
    scores.push({
      roleId: role.id,
      toRoleId: toRole.id,
      key: "distance",
      observed: Number(relation.distance.toFixed(2)),
      expected: `${constraint.distance.min ?? 0}..${constraint.distance.max ?? "∞"}`,
      similarity,
      available: true,
    });
    weight += 1;
    similaritySum += similarity;
  }

  if (constraint.minPointing !== undefined) {
    const available = relation.pointingAvailable;
    const similarity = available ? minMetricSimilarity(relation.pointing, constraint.minPointing) : 0;
    scores.push({
      roleId: role.id,
      toRoleId: toRole.id,
      key: "pointing",
      observed: Number(relation.pointing.toFixed(2)),
      expected: constraint.minPointing,
      similarity,
      available,
    });
    weight += 1.2;
    similaritySum += similarity * 1.2;
    if (!available || similarity < 0.5) satisfied = false;
  }

  if (constraint.minFacing !== undefined) {
    const available = relation.facingAvailable;
    const similarity = available ? minMetricSimilarity(relation.facing, constraint.minFacing) : 0;
    scores.push({
      roleId: role.id,
      toRoleId: toRole.id,
      key: "facing",
      observed: Number(relation.facing.toFixed(2)),
      expected: constraint.minFacing,
      similarity,
      available,
    });
    weight += 0.8;
    similaritySum += similarity * 0.8;
    if (!available || similarity < 0.5) satisfied = false;
  }

  return { scores, weight, satisfied };
}

interface Candidate {
  assignment: [number, number];
  roles: SceneRoleAssignment[];
  score: number;
  similarity: number;
  coverage: number;
  quality: number;
  mirrored: boolean;
  relationCoverage: number;
  constraints: SceneConstraintScore[];
  eligible: boolean;
}

function evaluateAssignment(
  template: SceneTemplate,
  scene: SceneObservation,
  people: [ScenePerson, ScenePerson],
  roles: [SceneRole, SceneRole],
  mirrored: boolean,
): Candidate {
  const scored = roles.map((role, i) => {
    const person = people[i];
    const panel = scorePanel(role.features, person.observation, mirrored, role.panelIndex);
    const assignment: SceneRoleAssignment = {
      roleId: role.id,
      personId: person.id,
      panelIndex: role.panelIndex,
      score: panel.score,
      similarity: panel.similarity,
      coverage: panel.coverage,
      quality: panel.quality,
      missingRequired: panel.missingRequired,
    };
    return { assignment, panel };
  });
  const assigned = scored.map((entry) => entry.assignment);

  const relation0 = relationBetween(scene, people[0].id, people[1].id);
  const relation1 = relationBetween(scene, people[1].id, people[0].id);
  const c0 = constraintScores(roles[0], roles[1], relation0, mirrored);
  const c1 = constraintScores(roles[1], roles[0], relation1, mirrored);
  const constraints = [...c0.scores, ...c1.scores];
  const relationWeight = c0.weight + c1.weight;
  const relationScore =
    relationWeight > 0 ? (c0.scores.concat(c1.scores).reduce((s, c) => s + c.similarity, 0) / constraints.length) : null;
  const relationCoverage = constraints.length
    ? constraints.filter((c) => c.available).length / constraints.length
    : 1;
  const relationSatisfied = c0.satisfied && c1.satisfied;

  const panels = scored.map((entry) => entry.panel);
  const roleScore = assigned.reduce((s, a) => s + a.score, 0) / Math.max(1, assigned.length);
  const score = relationScore === null ? roleScore : roleScore * 0.7 + relationScore * 100 * 0.3;
  const panelCoverage = assigned.reduce((s, a) => s + a.coverage, 0) / Math.max(1, assigned.length);
  const coverage = relationScore === null ? panelCoverage : panelCoverage * (0.5 + 0.5 * relationCoverage);
  const similarity = assigned.reduce((s, a) => s + a.similarity, 0) / Math.max(1, assigned.length);
  const quality = assigned.reduce((s, a) => s + a.quality, 0) / Math.max(1, assigned.length);
  const rolesEligible = panels.every((panel) => panelEligible(panel));
  const eligible =
    rolesEligible &&
    score >= (template.minScore ?? DISPLAY_GATE.minScore) &&
    coverage >= DISPLAY_GATE.coverage &&
    quality >= DISPLAY_GATE.quality &&
    relationSatisfied;

  return {
    assignment: [scene.persons.indexOf(people[0]), scene.persons.indexOf(people[1])],
    roles: assigned,
    score,
    similarity,
    coverage,
    quality,
    mirrored,
    relationCoverage,
    constraints,
    eligible,
  };
}

/** Return the best two-role/panel assignment for a scene, or null when fewer than two people are visible. */
export function matchSceneTemplate(template: SceneTemplate, scene: SceneObservation): SceneMatch | null {
  if (scene.persons.length < 2) return null;
  if (template.roles.length !== 2) throw new RangeError("A scene template needs exactly two roles.");

  const mirrorOptions = template.allowMirror === false ? [false] : [false, true];
  let best: Candidate | null = null;

  for (let i = 0; i < scene.persons.length; i++) {
    for (let j = 0; j < scene.persons.length; j++) {
      if (i === j) continue;
      const people: [ScenePerson, ScenePerson] = [scene.persons[i], scene.persons[j]];
      for (const mirrored of mirrorOptions) {
        const candidate = evaluateAssignment(template, scene, people, template.roles, mirrored);
        if (
          !best ||
          (candidate.eligible && !best.eligible) ||
          (candidate.eligible === best.eligible && candidate.score > best.score) ||
          (candidate.eligible === best.eligible &&
            candidate.score === best.score &&
            !candidate.mirrored &&
            best.mirrored)
        ) {
          best = candidate;
        }
      }
    }
  }

  const chosen = best as Candidate;
  return {
    template,
    assignments: chosen.roles,
    score: Math.round(chosen.score),
    similarity: chosen.similarity,
    coverage: chosen.coverage,
    quality: chosen.quality,
    mirrored: chosen.mirrored,
    relationCoverage: chosen.relationCoverage,
    constraints: chosen.constraints,
    eligible: chosen.eligible,
  };
}

/** Search scene templates, returning only eligible matches. */
export function searchScene(
  scene: SceneObservation,
  templates: SceneTemplate[],
  limit = 3,
): SceneMatch[] {
  return templates
    .map((template) => matchSceneTemplate(template, scene))
    .filter((match): match is SceneMatch => !!match && match.eligible)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/**
 * Safe adapter for existing catalog rows: a two-actor, two-panel `MemeTemplate`
 * becomes a role template with no relation constraints. Two-person rows added
 * later can carry explicit side/distance rules in the scene schema.
 */
export function sceneTemplateFromMeme(template: MemeTemplate): SceneTemplate | null {
  const actors = [...new Set(template.panels.map((panel) => panel.actor ?? "a"))];
  if (actors.length !== 2) return null;
  const roles = actors.map((actor) => {
    const panelIndex = template.panels.findIndex((panel) => (panel.actor ?? "a") === actor);
    const panel = template.panels[panelIndex];
    return {
      id: actor,
      label: panel.label,
      panelIndex,
      features: panel.features,
    };
  });
  return {
    id: template.id,
    name: template.name,
    roles: roles as [SceneRole, SceneRole],
  };
}
