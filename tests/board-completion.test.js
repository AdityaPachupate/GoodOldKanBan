import test from "node:test";
import assert from "node:assert/strict";
import {
  computeTaskCreditContributors,
  getLastBoardColumn,
  validateCompletionColumn
} from "../routes/board.js";

test("getLastBoardColumn queries the rightmost column by position DESC, id DESC", async () => {
  const seen = [];
  const runner = {
    async query(sql, params) {
      seen.push({ sql, params });
      return { rows: [{ id: "col_done", name: "Done" }] };
    }
  };

  const col = await getLastBoardColumn(runner, 1);
  assert.deepEqual(col, { id: "col_done", name: "Done" });
  assert.equal(seen[0].params[0], 1);
  assert.match(seen[0].sql, /ORDER BY position DESC, id DESC/i);
});

test("validateCompletionColumn allows completion only when ticket is in the last column", async () => {
  const runner = {
    async query() {
      return { rows: [{ id: "col_deployed", name: "Deployed" }] };
    }
  };

  const allowed = await validateCompletionColumn(runner, 1, "col_deployed");
  assert.equal(allowed.ok, true);
  assert.deepEqual(allowed.lastColumn, { id: "col_deployed", name: "Deployed" });

  const rejected = await validateCompletionColumn(runner, 1, "col_working");
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /Deployed/);

  const emptyRunner = { async query() { return { rows: [] }; } };
  const noCols = await validateCompletionColumn(emptyRunner, 1, "col_done");
  assert.equal(noCols.ok, false);
});

test("computeTaskCreditContributors credits assigned worker even when marked complete by someone else", () => {
  const alice = { id: 10, username: "alice", display_name: "Alice", badge_color: "#ffddaa" };
  const contributors = computeTaskCreditContributors({
    assignees: [alice],
    assignedTo: alice,
    subtasks: []
  });

  assert.equal(contributors.length, 1);
  assert.equal(contributors[0].id, 10);
  assert.equal(contributors[0].credit_share, 1);
  assert.equal(contributors[0].share_pct, 100);
});

test("computeTaskCreditContributors splits credit fairly across multiple contributors & done subtasks", () => {
  const alice = { id: 10, username: "alice", display_name: "Alice", badge_color: "#ffddaa" };
  const bob = { id: 11, username: "bob", display_name: "Bob", badge_color: "#cce0ff" };
  const carol = { id: 12, username: "carol", display_name: "Carol", badge_color: "#ccffcc" };

  // Two co-assignees, no subtasks => 50% / 50%
  const coAssignees = computeTaskCreditContributors({
    assignees: [alice, bob],
    subtasks: []
  });
  assert.deepEqual(
    coAssignees.map((c) => [c.id, c.share_pct]),
    [[10, 50], [11, 50]]
  );
  assert.equal(coAssignees.reduce((s, c) => s + c.share_pct, 0), 100);

  // Alice owns card (weight 1) + 1 done subtask (weight +1 = 2); Carol completed 2 subtasks (weight 2);
  // Bob has an UNFINISHED subtask (is_done: false => 0 credit)
  const mixed = computeTaskCreditContributors({
    assignees: [alice],
    subtasks: [
      { id: "s1", is_done: true, assigned_to: alice },
      { id: "s2", is_done: true, assigned_to: carol },
      { id: "s3", is_done: true, assigned_to: carol },
      { id: "s4", is_done: false, assigned_to: bob }
    ]
  });
  assert.equal(mixed.length, 2);
  assert.deepEqual(
    mixed.map((c) => [c.id, c.share_pct, c.done_subtasks]),
    [[10, 50, 1], [12, 50, 2]]
  );

  // Unassigned card with done subtasks only: Alice 1 done, Carol 2 done => 33% / 67% (sum 100%)
  const subtaskOnly = computeTaskCreditContributors({
    assignees: [],
    subtasks: [
      { id: "s1", is_done: true, assigned_to: alice },
      { id: "s2", is_done: true, assigned_to: carol },
      { id: "s3", is_done: true, assigned_to: carol }
    ]
  });
  assert.equal(subtaskOnly.reduce((s, c) => s + c.share_pct, 0), 100);
  assert.equal(subtaskOnly.find((c) => c.id === 12).share_pct, 67);
  assert.equal(subtaskOnly.find((c) => c.id === 10).share_pct, 33);

  // Completely unassigned card with 0 done subtask owners => unattributed []
  const unattributed = computeTaskCreditContributors({ assignees: [], subtasks: [] });
  assert.deepEqual(unattributed, []);
});
