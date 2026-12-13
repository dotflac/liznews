// Shared liznews API logic — used by both the Pages Functions
// (functions/api/*) and the standalone Worker (src/index.js).
// `db` is a D1Database (or any object with .prepare().bind().first/.all/.run).
// All timestamps are Unix seconds (UTC).

export function normalizeUrl(raw) {
  const u = new URL(raw.trim());
  u.protocol = u.protocol.toLowerCase();
  u.hostname = u.hostname.toLowerCase().replace(/^www\./, "");
  // Strip tracking params; keep the rest, sorted, so the same link
  // with different utm tags still counts as a duplicate.
  const keep = [...u.searchParams.entries()]
    .filter(([k]) => !/^utm_|^fbclid$|^gclid$|^mc_/i.test(k))
    .sort(([a], [b]) => a.localeCompare(b));
  u.search = "";
  for (const [k, v] of keep) u.searchParams.append(k, v);
  if (u.pathname.length > 1) u.pathname = u.pathname.replace(/\/+$/, "");
  u.hash = "";
  return u.toString();
}

function newId() {
  return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const POST_FIELDS = `
  p.id, p.title, p.url, p.author_name, p.poster_token, p.created_at,
  COALESCE(SUM(v.value), 0) AS score
`;

async function listPosts(db, { sort = "new", voterId = null } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const dayStart = now - (now % 86400); // start of today, UTC
  const weekStart = now - 7 * 86400;

  let where = "";
  let order = "p.created_at DESC";
  if (sort === "today") {
    where = "WHERE p.created_at >= ?";
    order = "score DESC, p.created_at DESC";
  } else if (sort === "week") {
    where = "WHERE p.created_at >= ?";
    order = "score DESC, p.created_at DESC";
  } else if (sort === "top") {
    order = "score DESC, p.created_at DESC";
  }
  const params = sort === "today" ? [dayStart] : sort === "week" ? [weekStart] : [];

  const { results } = await db
    .prepare(
      `SELECT ${POST_FIELDS} FROM posts p
       LEFT JOIN votes v ON v.post_id = p.id
       ${where}
       GROUP BY p.id
       ORDER BY ${order} LIMIT 100`
    )
    .bind(...params)
    .all();

  // Per-browser vote + ownership, in one extra query per list (fine at this scale).
  let myVotes = {};
  if (voterId) {
    const { results: mine } = await db
      .prepare("SELECT post_id, value FROM votes WHERE voter_id = ?")
      .bind(voterId)
      .all();
    myVotes = Object.fromEntries((mine || []).map((r) => [r.post_id, r.value]));
  }

  return (results || []).map((p) => ({
    id: p.id,
    title: p.title,
    url: p.url,
    author_name: p.author_name || null,
    created_at: p.created_at,
    score: p.score,
    myVote: myVotes[p.id] || 0,
    mine: voterId ? p.poster_token === voterId : false,
    // `mine` is true when the poster's token matches this browser's
    // voter id — see createPost: the frontend sends the same id as
    // both voter_id and poster_token, so delete works per-browser
    // without accounts. (poster_token itself is never returned.)
  }));
}

// The frontend sends one stable per-browser id as both voter_id and
// poster_token, so `mine` above works. If a caller sends a distinct
// poster_token, ownership is checked against that instead — the
// delete handler therefore takes the token the client supplies.
async function createPost(db, { title, url, name, voterId, posterToken }) {
  title = (title || "").trim();
  if (!title || title.length > 200) throw Object.assign(new Error("Title is required (max 200 characters)."), { status: 400 });
  if (!url || typeof url !== "string") throw Object.assign(new Error("A URL is required."), { status: 400 });
  let normalized;
  try {
    normalized = normalizeUrl(url);
    if (!/^https?:\/\//.test(normalized)) throw new Error("bad scheme");
  } catch {
    throw Object.assign(new Error("That doesn't look like a valid http(s) URL."), { status: 400 });
  }
  if (!voterId || !posterToken) throw Object.assign(new Error("Missing browser id."), { status: 400 });

  const existing = await db
    .prepare("SELECT id FROM posts WHERE url_normalized = ?")
    .bind(normalized)
    .first();
  if (existing) {
    throw Object.assign(new Error("That link is already on the board."), { status: 409 });
  }

  const id = newId();
  const createdAt = Math.floor(Date.now() / 1000);
  await db
    .prepare("INSERT INTO posts (id, title, url, url_normalized, author_name, poster_token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, title, normalized, normalized, name ? String(name).slice(0, 40) : null, posterToken, createdAt)
    .run();
  // The poster starts with a +1, like HN.
  await db
    .prepare("INSERT INTO votes (post_id, voter_id, value, created_at) VALUES (?, ?, 1, ?)")
    .bind(id, voterId, createdAt)
    .run();
  return { id, title, url: normalized, author_name: name || null, created_at: createdAt, score: 1, myVote: 1, mine: true };
}

async function getScore(db, postId) {
  const row = await db
    .prepare("SELECT COALESCE(SUM(value), 0) AS score FROM votes WHERE post_id = ?")
    .bind(postId)
    .first();
  return row ? row.score : 0;
}

// Vote semantics (the bit the prototype got wrong once — flip must work):
//  - no existing vote  -> insert the new direction, return it
//  - same direction    -> remove the vote (toggle off), return 0
//  - opposite direction-> UPDATE to the new direction, return it
async function vote(db, { postId, voterId, direction }) {
  if (direction !== 1 && direction !== -1) throw Object.assign(new Error("direction must be 1 or -1."), { status: 400 });
  if (!voterId) throw Object.assign(new Error("Missing browser id."), { status: 400 });
  const post = await db.prepare("SELECT id FROM posts WHERE id = ?").bind(postId).first();
  if (!post) throw Object.assign(new Error("No such link."), { status: 404 });

  const existing = await db
    .prepare("SELECT value FROM votes WHERE post_id = ? AND voter_id = ?")
    .bind(postId, voterId)
    .first();
  const now = Math.floor(Date.now() / 1000);
  let myVote;
  if (!existing) {
    await db.prepare("INSERT INTO votes (post_id, voter_id, value, created_at) VALUES (?, ?, ?, ?)").bind(postId, voterId, direction, now).run();
    myVote = direction;
  } else if (existing.value === direction) {
    await db.prepare("DELETE FROM votes WHERE post_id = ? AND voter_id = ?").bind(postId, voterId).run();
    myVote = 0;
  } else {
    await db.prepare("UPDATE votes SET value = ?, created_at = ? WHERE post_id = ? AND voter_id = ?").bind(direction, now, postId, voterId).run();
    myVote = direction;
  }
  return { post_id: postId, myVote, score: await getScore(db, postId) };
}

async function deletePost(db, { postId, posterToken }) {
  if (!posterToken) throw Object.assign(new Error("Missing browser id."), { status: 400 });
  const post = await db.prepare("SELECT poster_token FROM posts WHERE id = ?").bind(postId).first();
  if (!post) throw Object.assign(new Error("No such link."), { status: 404 });
  if (post.poster_token !== posterToken) {
    throw Object.assign(new Error("You can only delete links you posted from this browser."), { status: 403 });
  }
  await db.prepare("DELETE FROM votes WHERE post_id = ?").bind(postId).run();
  await db.prepare("DELETE FROM posts WHERE id = ?").bind(postId).run();
  return { deleted: true, id: postId };
}

export { listPosts, createPost, vote, deletePost };
