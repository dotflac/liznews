// liznews frontend — plain JS, no framework.
// One vote per browser: a voter id + a poster token, both stored in
// localStorage and sent with every request. The server enforces them.

const $ = (sel) => document.querySelector(sel);
const postsEl = $("#posts");
const emptyEl = $("#empty");
const loadErrorEl = $("#load-error");
const form = $("#post-form");
const formError = $("#form-error");

let sort = "new";

function getOrCreate(key) {
  let v = localStorage.getItem(key);
  if (!v) {
    v = (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + "-" + Math.random().toString(36).slice(2));
    localStorage.setItem(key, v);
  }
  return v;
}
const voterId = () => getOrCreate("liznews:browser_id");
// One stable per-browser id is used for both voting and proving
// you posted a link, so delete works without accounts.
const posterToken = () => voterId();

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "request failed");
    err.status = res.status;
    throw err;
  }
  return data;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

function timeAgo(ts) {
  const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + "m ago";
  if (s < 86400) return Math.floor(s / 3600) + "h ago";
  return Math.floor(s / 86400) + "d ago";
}

function render(posts) {
  postsEl.innerHTML = "";
  emptyEl.hidden = posts.length !== 0;
  for (const p of posts) {
    const li = document.createElement("li");
    li.className = "post";
    const domain = (() => { try { return new URL(p.url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
    li.innerHTML = `
      <div class="votes">
        <button class="vote up ${p.myVote === 1 ? "on" : ""}" data-id="${esc(p.id)}" data-dir="1" aria-label="Upvote">▲</button>
        <span class="score ${p.score < 0 ? "negative" : ""}">${p.score}</span>
        <button class="vote down ${p.myVote === -1 ? "on" : ""}" data-id="${esc(p.id)}" data-dir="-1" aria-label="Downvote">▼</button>
      </div>
      <div class="post-body">
        <a class="post-title" href="${esc(p.url)}" target="_blank" rel="noopener noreferrer">${esc(p.title)}</a>
        <span class="domain"> (${esc(domain)})</span>
        <div class="post-meta">
          ${p.score} point${p.score === 1 || p.score === -1 ? "" : "s"} · ${p.author_name ? "by " + esc(p.author_name) + " · " : ""}${timeAgo(p.created_at)}
          ${p.mine ? ` · <button class="delete" data-id="${esc(p.id)}">delete</button>` : ""}
        </div>
      </div>`;
    postsEl.appendChild(li);
  }
}

async function load() {
  loadErrorEl.hidden = true;
  try {
    const posts = await api(`/api/posts?sort=${sort}&voter_id=${encodeURIComponent(voterId())}`);
    render(posts);
  } catch (e) {
    loadErrorEl.hidden = false;
  }
}

postsEl.addEventListener("click", async (e) => {
  const voteBtn = e.target.closest(".vote");
  if (voteBtn) {
    const id = voteBtn.dataset.id;
    const direction = Number(voteBtn.dataset.dir);
    try {
      await api(`/api/posts/${encodeURIComponent(id)}/vote`, {
        method: "POST",
        body: JSON.stringify({ voter_id: voterId(), direction }),
      });
      await load();
    } catch (err) { /* voting is best-effort in the UI; a reload shows the true state */ }
    return;
  }
  const delBtn = e.target.closest(".delete");
  if (delBtn) {
    if (!confirm("Delete this link?")) return;
    try {
      await api(`/api/posts/${encodeURIComponent(delBtn.dataset.id)}/delete`, {
        method: "POST",
        body: JSON.stringify({ poster_token: posterToken() }),
      });
      await load();
    } catch (err) {
      alert(err.message || "Couldn't delete that link.");
    }
  }
});

document.querySelectorAll(".sort").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".sort").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    sort = btn.dataset.sort;
    load();
  });
});

$("#toggle-form").addEventListener("click", () => {
  form.hidden = false;
  $("#toggle-form").hidden = true;
  const nameInput = form.elements.name;
  nameInput.value = localStorage.getItem("liznews:name") || "";
  form.elements.title.focus();
});
$("#cancel-form").addEventListener("click", () => {
  form.hidden = true;
  $("#toggle-form").hidden = false;
  formError.hidden = true;
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  formError.hidden = true;
  const title = form.elements.title.value.trim();
  const url = form.elements.url.value.trim();
  const name = form.elements.name.value.trim();
  if (name) localStorage.setItem("liznews:name", name);
  try {
    await api("/api/posts", {
      method: "POST",
      body: JSON.stringify({ title, url, name: name || undefined, voter_id: voterId(), poster_token: posterToken() }),
    });
    form.reset();
    form.hidden = true;
    $("#toggle-form").hidden = false;
    sort = "new";
    document.querySelectorAll(".sort").forEach((b) => b.classList.toggle("active", b.dataset.sort === "new"));
    await load();
  } catch (err) {
    formError.textContent = err.status === 409
      ? "That link is already on the board — have a look, it's probably already getting votes."
      : (err.message || "Couldn't post that link.");
    formError.hidden = false;
  }
});

load();
