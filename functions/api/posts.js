import { listPosts, createPost } from "../lib.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function err(e) {
  return json({ error: e.message || "Something went wrong." }, e.status || 500);
}

// GET  /api/posts?sort=new|today|week|top&voter_id=...
// POST /api/posts  { title, url, name?, voter_id, poster_token }
export async function onRequest(context) {
  const { request, env } = context;
  try {
    if (request.method === "GET") {
      const url = new URL(request.url);
      const posts = await listPosts(env.DB, {
        sort: url.searchParams.get("sort") || "new",
        voterId: url.searchParams.get("voter_id") || null,
      });
      return json(posts);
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
    return err(e);
  }
}
