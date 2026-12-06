// Fill every [data-github-stars] with the repo's star count (cached for the
// session: GitHub allows 60 unauthenticated API calls an hour per visitor).
const KEY = "inkless-stars";

function show(count) {
  for (const el of document.querySelectorAll("[data-github-stars]")) {
    el.textContent = `★ ${count.toLocaleString()}`;
    el.setAttribute("aria-label", `${count} GitHub stars`);
    el.hidden = false;
  }
}

let cached = null;
try { cached = sessionStorage.getItem(KEY); } catch {}
if (cached !== null) show(Number(cached));
else {
  fetch("https://api.github.com/repos/apresmoi/inkless")
    .then((r) => (r.ok ? r.json() : null))
    .then((repo) => {
      if (typeof repo?.stargazers_count !== "number") return;
      try { sessionStorage.setItem(KEY, String(repo.stargazers_count)); } catch {}
      show(repo.stargazers_count);
    })
    .catch(() => {});
}
