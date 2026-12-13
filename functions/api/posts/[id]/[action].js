import { vote, deletePost } from "../../../lib.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

// POST /api/posts/:id/vote    { voter_id, direction: 1 | -1 }
// POST /api/posts/:id/delete  { poster_token }
export async function onRequest(context) {
  const { request, env, params } = context;
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);
  const id = params.id;
  const action = params.action; // "vote" | "delete"
  try {
    const body = await request.json().catch(() => ({}));
    if (action === "vote") {
      return json(await vote(env.DB, { postId: id, voterId: body.voter_id, direction: body.direction }));
    }
    if (action === "delete") {
      return json(await deletePost(env.DB, { postId: id, posterToken: body.poster_token }));
    }
    return json({ error: "Unknown action." }, 404);
  } catch (e) {
    return json({ error: e.message || "Something went wrong." }, e.status || 500);
  }
}
