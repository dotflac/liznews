// Smoke test for src/lib.js against a tiny in-memory fake D1.
// Run: npm test   (node --test scripts/smoke.test.mjs)
// No network, no Cloudflare account needed.
import test from "node:test";
import assert from "node:assert/strict";
import { listPosts, createPost, vote, deletePost, normalizeUrl } from "../src/lib.js";

// Minimal D1-shaped fake: supports only the SQL shapes lib.js uses.
function fakeDb() {
  const posts = [];
  const votes = [];
  const score = (id) => votes.filter((v) => v.post_id === id).reduce((s, v) => s + v.value, 0);
  return {
    _posts: posts, _votes: votes,
    prepare(sql) {
      const q = sql.replace(/\s+/g, " ").trim();
      return {
        bind(...args) {
          return {
            async first() {
              if (q.startsWith("SELECT id FROM posts WHERE url_normalized")) {
                const p = posts.find((x) => x.url_normalized === args[0]);
                return p ? { id: p.id } : null;
              }
              if (q.startsWith("SELECT id FROM posts WHERE id")) {
                const p = posts.find((x) => x.id === args[0]);
                return p ? { id: p.id } : null;
              }
              if (q.startsWith("SELECT poster_token FROM posts")) {
                const p = posts.find((x) => x.id === args[0]);
                return p ? { poster_token: p.poster_token } : null;
              }
              if (q.startsWith("SELECT value FROM votes")) {
                const v = votes.find((x) => x.post_id === args[0] && x.voter_id === args[1]);
                return v ? { value: v.value } : null;
              }
              if (q.startsWith("SELECT COALESCE(SUM(value)")) {
                return { score: score(args[0]) };
              }
              throw new Error("fakeDb first(): unhandled SQL: " + q);
            },
            async all() {
              if (q.includes("FROM posts p")) {
                let rows = posts.map((p) => ({ ...p, score: score(p.id) }));
                // WHERE p.created_at >= ? (today / week)
                if (q.includes("WHERE p.created_at >=")) rows = rows.filter((p) => p.created_at >= args[0]);
                if (q.includes("ORDER BY score DESC")) rows.sort((a, b) => b.score - a.score || b.created_at - a.created_at);
                else rows.sort((a, b) => b.created_at - a.created_at);
                return { results: rows.slice(0, 100) };
              }
              if (q.startsWith("SELECT post_id, value FROM votes")) {
                return { results: votes.filter((v) => v.voter_id === args[0]).map((v) => ({ post_id: v.post_id, value: v.value })) };
              }
              throw new Error("fakeDb all(): unhandled SQL: " + q);
            },
            async run() {
              if (q.startsWith("INSERT INTO posts")) {
                const [id, title, url, url_normalized, author_name, poster_token, created_at] = args;
                posts.push({ id, title, url, url_normalized, author_name, poster_token, created_at });
              } else if (q.startsWith("INSERT INTO votes")) {
                // Two shapes: the poster's starter +1 is a literal 1 in SQL
                // (3 bind args), a normal vote has 4 bind args.
                if (q.includes("VALUES (?, ?, 1, ?)")) {
                  const [post_id, voter_id, created_at] = args;
                  votes.push({ post_id, voter_id, value: 1, created_at });
                } else {
                  const [post_id, voter_id, value, created_at] = args;
                  votes.push({ post_id, voter_id, value, created_at });
                }
              } else if (q.startsWith("UPDATE votes SET value")) {
                const [value, created_at, post_id, voter_id] = args;
                const v = votes.find((x) => x.post_id === post_id && x.voter_id === voter_id);
                if (v) { v.value = value; v.created_at = created_at; }
              } else if (q.startsWith("DELETE FROM votes WHERE post_id = ? AND voter_id")) {
                const i = votes.findIndex((x) => x.post_id === args[0] && x.voter_id === args[1]);
                if (i >= 0) votes.splice(i, 1);
              } else if (q.startsWith("DELETE FROM votes WHERE post_id")) {
                for (let i = votes.length - 1; i >= 0; i--) if (votes[i].post_id === args[0]) votes.splice(i, 1);
              } else if (q.startsWith("DELETE FROM posts")) {
                const i = posts.findIndex((x) => x.id === args[0]);
                if (i >= 0) posts.splice(i, 1);
              } else throw new Error("fakeDb run(): unhandled SQL: " + q);
              return { success: true };
            },
          };
        },
      };
    },
  };
}

test("normalizeUrl strips utm params and www", () => {
  assert.equal(normalizeUrl("https://www.example.com/foo/?utm_source=x&b=2"), "https://example.com/foo?b=2");
});

test("create, duplicate refusal, vote flip, toggle, delete", async () => {
  const db = fakeDb();
  const a = await createPost(db, { title: "Cool thing", url: "https://example.com/cool?utm_source=x", name: "sniff", voterId: "browser-1", posterToken: "browser-1" });
  assert.equal(a.score, 1);
  assert.equal(a.myVote, 1);

  // Duplicate URL (same after normalisation) -> 409
  await assert.rejects(
    () => createPost(db, { title: "Again", url: "https://example.com/cool", voterId: "browser-2", posterToken: "browser-2" }),
    (e) => e.status === 409
  );

  // Another browser upvotes -> 2, then flips to downvote -> 0, myVote -1
  let r = await vote(db, { postId: a.id, voterId: "browser-2", direction: 1 });
  assert.deepEqual([r.myVote, r.score], [1, 2]);
  r = await vote(db, { postId: a.id, voterId: "browser-2", direction: -1 });
  assert.deepEqual([r.myVote, r.score], [-1, 0]);
  // Same direction again -> toggle off -> score back to 1
  r = await vote(db, { postId: a.id, voterId: "browser-2", direction: -1 });
  assert.deepEqual([r.myVote, r.score], [0, 1]);

  // Delete by someone else -> 403; by poster -> ok
  await assert.rejects(
    () => deletePost(db, { postId: a.id, posterToken: "browser-2" }),
    (e) => e.status === 403
  );
  const d = await deletePost(db, { postId: a.id, posterToken: "browser-1" });
  assert.equal(d.deleted, true);
  assert.equal((await listPosts(db, {})).length, 0);
});

test("sorts: new, top today, top this week", async () => {
  const db = fakeDb();
  const now = Math.floor(Date.now() / 1000);
  const old = await createPost(db, { title: "Old", url: "https://example.com/old", voterId: "b1", posterToken: "b1" });
  const fresh = await createPost(db, { title: "Fresh", url: "https://example.com/fresh", voterId: "b1", posterToken: "b1" });
  // Make "old" 10 days old and heavily upvoted, "fresh" new with 1 point.
  db._posts.find((p) => p.id === old.id).created_at = now - 10 * 86400;
  await vote(db, { postId: old.id, voterId: "b2", direction: 1 });
  await vote(db, { postId: old.id, voterId: "b3", direction: 1 });

  const today = await listPosts(db, { sort: "today" });
  assert.deepEqual(today.map((p) => p.title), ["Fresh"]);
  const week = await listPosts(db, { sort: "week" });
  assert.deepEqual(week.map((p) => p.title), ["Fresh"]);
  const top = await listPosts(db, { sort: "top" });
  assert.deepEqual(top.map((p) => p.title), ["Old", "Fresh"]);
  const newest = await listPosts(db, { sort: "new" });
  assert.deepEqual(newest.map((p) => p.title), ["Fresh", "Old"]);
});
