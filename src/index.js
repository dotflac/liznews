// Standalone Worker alternative to Pages Functions.
// Serves the static frontend from ./public (Workers Static Assets)
// and the same /api/* routes as functions/api/*, backed by D1.
// Deploy with: wrangler deploy
// (Set `assets.directory = "./public"` in wrangler.toml.)
import { listPosts, createPost, vote, deletePost } from "./lib.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === "/api/posts") {
      try {
        if (request.method === "GET") {
          return json(await listPosts(env.DB, {
            sort: url.searchParams.get("sort") || "new",
            voterId: url.searchParams.get("voter_id") || null,
          }));
        }
        if (request.method === "POST") {
          const body = await request.json().catch(() => ({}));
          const post = await createPost(env.DB, {
            title: body.title,
            url: body.url,
            name: body.name,
            voterId: body.voter_id,
            posterToken: body.poster_token,
          });
          return json(post, 201);
        }
        return json({ error: "Method not allowed." }, 405);
      } catch (e) {
        return json({ error: e.message || "Something went wrong." }, e.status || 500);
      }
    }

    const m = url.pathname.match(/^\/api\/posts\/([^/]+)\/(vote|delete)$/);
    if (m && request.method === "POST") {
      const [, id, action] = m;
      try {
        const body = await request.json().catch(() => ({}));
        if (action === "vote") {
          return json(await vote(env.DB, { postId: id, voterId: body.voter_id, direction: body.direction }));
        }
        return json(await deletePost(env.DB, { postId: id, posterToken: body.poster_token }));
      } catch (e) {
        return json({ error: e.message || "Something went wrong." }, e.status || 500);
      }
    }

    // Anything else: the static frontend (env.ASSETS, Workers Static Assets).
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response("Not found", { status: 404 });
  },
};
