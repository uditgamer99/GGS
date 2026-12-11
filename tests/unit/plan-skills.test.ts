import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { PathGuard } from "../../src/security/path-guard.ts";
import { Policy } from "../../src/security/policy.ts";
import { BUILTIN_AGENTS } from "../../src/agents/definitions.ts";
import { validatePlan, extractPlanObject } from "../../src/orchestrator/plan.ts";
import { discoverSkills, selectSkills, keywordsFor } from "../../src/skills/skills.ts";
import { makeWorkspace, cleanup } from "../helpers.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));

function planContext(root: string): { guard: PathGuard; policy: Policy; projectManager: "project-manager" } {
  return {
    guard: new PathGuard(root),
    policy: new Policy(BUILTIN_AGENTS),
    projectManager: "project-manager",
  };
}

test("plan validation accepts a well-formed, ordered plan", async () => {
  const root = await makeWorkspace("ggs-plan-ok");
  try {
    const plan = validatePlan(
      {
        summary: "Design then implement a feature.",
        tasks: [
          {
            title: "Design feature",
            description: "Write the design.",
            agent: "game-designer",
            acceptanceCriteria: ["Design document exists"],
            files: ["docs/design/feature.md"],
            dependsOn: [],
          },
          {
            title: "Implement feature",
            description: "Implement it.",
            agent: "lead-programmer",
            acceptanceCriteria: ["Code exists", "Tests pass"],
            files: ["src/feature.ts", "tests/feature.test.ts"],
            dependsOn: [0],
            priority: "high",
          },
        ],
        assumptions: ["Node.js workspace"],
        limitations: [],
      },
      planContext(root),
    );
    assert.equal(plan.tasks.length, 2);
    assert.deepEqual(plan.tasks[1]?.dependsOn, [0]);
    assert.equal(plan.tasks[1]?.priority, "high");
  } finally {
    await cleanup(root);
  }
});

test("plan validation rejects protected paths, unknown agents and dependency cycles", async () => {
  const root = await makeWorkspace("ggs-plan-bad");
  try {
    const context = planContext(root);
    const base = {
      summary: "A plan.",
      tasks: [
        {
          title: "Bad path",
          description: "Write policy.",
          agent: "lead-programmer",
          acceptanceCriteria: ["x"],
          files: ["src/security/policy.ts"],
        },
      ],
    };
    assert.throws(() => validatePlan(base, context), /protected|invalid/i);

    assert.throws(
      () =>
        validatePlan(
          {
            summary: "A plan.",
            tasks: [
              {
                title: "Unknown agent",
                description: "Do work.",
                agent: "hacker",
                acceptanceCriteria: ["x"],
                files: ["src/a.ts"],
              },
            ],
          },
          context,
        ),
      /unknown agent/,
    );

    assert.throws(
      () =>
        validatePlan(
          {
            summary: "A plan.",
            tasks: [
              {
                title: "A",
                description: "A",
                agent: "lead-programmer",
                acceptanceCriteria: ["x"],
                files: ["src/a.ts"],
                dependsOn: [1],
              },
              {
                title: "B",
                description: "B",
                agent: "lead-programmer",
                acceptanceCriteria: ["x"],
                files: ["src/b.ts"],
                dependsOn: [0],
              },
            ],
          },
          context,
        ),
      /cycle/,
    );

    assert.throws(
      () =>
        validatePlan(
          {
            summary: "A plan.",
            tasks: [
              {
                title: "Design doc",
                description: "Design.",
                agent: "game-designer",
                acceptanceCriteria: ["doc"],
                files: ["docs/design/a.md"],
              },
              {
                title: "Code",
                description: "Code.",
                agent: "game-designer",
                acceptanceCriteria: ["code"],
                files: ["src/a.ts"],
              },
            ],
          },
          context,
        ),
      /cannot write/,
    );
  } finally {
    await cleanup(root);
  }
});

test("plan extraction supports nested and direct task arrays", () => {
  const nested = extractPlanObject("", { plan: { summary: "s", tasks: [] } });
  assert.deepEqual(nested, { summary: "s", tasks: [] });
  const direct = extractPlanObject(JSON.stringify({ summary: "s", tasks: [{ title: "a" }] }));
  assert.ok(direct && typeof direct === "object");
});

test("skill discovery validates the real skill library", async () => {
  const { skills, issues } = await discoverSkills(REPO_ROOT);
  assert.ok(skills.length >= 10, `expected the real skill library, found ${skills.length}`);
  const errors = issues.filter((issue) => issue.severity === "error");
  assert.deepEqual(errors, []);
  assert.ok(skills.every((skill) => skill.name.length > 0 && skill.description.length > 0));
  assert.ok(skills.some((skill) => skill.id.startsWith("skills/")));
});

test("skill selection is relevant, bounded and never bulk-loads the library", async () => {
  const { skills } = await discoverSkills(REPO_ROOT);
  const selected = selectSkills(skills, {
    text: "Design a Godot UI screen with touch controls and accessibility",
    agentHints: ["game-ui-ux", "godot-ui-control"],
    max: 3,
  });
  assert.ok(selected.length > 0);
  assert.ok(selected.length <= 3);
  assert.ok(selected.every((entry) => entry.score > 0 && entry.reasons.length > 0));
  assert.ok(
    selected.some((entry) => /ui|ux|godot/i.test(entry.skill.id)),
    `unexpected selection: ${selected.map((entry) => entry.skill.id).join(", ")}`,
  );
  const unrelated = selectSkills(skills, { text: "quantum chromodynamics lattice", max: 3 });
  assert.equal(unrelated.length, 0);
  assert.ok(keywordsFor("The quick brown fox").includes("quick"));
});
