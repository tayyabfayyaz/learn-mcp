/**
 * The three small pages the OAuth flow sends a person to. Better Auth runs the
 * flow; these pages only collect the person's input and post it to Better Auth's
 * own endpoints under /api/auth.
 *
 * Each page passes along `oauth_query`: the signed query string Better Auth put
 * on the page's URL. It tells Better Auth which client and which authorization
 * request the person is answering, and its signature stops it being tampered with.
 *
 * Nothing from the URL is written into the HTML. The script reads it and shows
 * it with textContent, so a crafted link can't inject markup.
 */

const STYLE = `
  body { font-family: system-ui, sans-serif; max-width: 26rem; margin: 3rem auto; padding: 0 1rem; color: #1a1a1a; }
  h1 { font-size: 1.4rem; }
  label { display: block; margin: .8rem 0 .2rem; }
  input { width: 100%; padding: .5rem; box-sizing: border-box; }
  button { margin-top: 1rem; padding: .55rem 1rem; cursor: pointer; }
  .muted { color: #666; font-size: .9rem; }
  .error { color: #b00020; min-height: 1.2rem; }
  @media (prefers-color-scheme: dark) { body { background: #121212; color: #eee; } .muted { color: #aaa; } }
`;

// Shared by every page: post JSON to Better Auth with the signed oauth_query, then
// follow the redirect Better Auth returns (back into the OAuth flow, or to the client).
const SCRIPT_HELPERS = `
  const oauthQuery = window.location.search.slice(1);
  const errorBox = document.getElementById("error");
  async function post(path, body) {
    errorBox.textContent = "";
    const response = await fetch("/api/auth" + path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ ...body, oauth_query: oauthQuery }),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      errorBox.textContent = data.message || data.error_description || "Something went wrong. Please try again.";
      return;
    }
    const next = data.url || data.redirect_uri;
    if (next) window.location.href = next;
  }
`;

function page(title: string, body: string, script: string): Response {
	const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>${STYLE}</style>
</head>
<body>
${body}
<p id="error" class="error" role="alert"></p>
<script>${SCRIPT_HELPERS}${script}</script>
</body>
</html>`;
	return new Response(html, {
		headers: {
			"content-type": "text/html; charset=utf-8",
			// Only our own inline script runs, and no other site may frame the sign-in page.
			"content-security-policy":
				"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'",
			"cache-control": "no-store",
		},
	});
}

/** Sign in, or create an account, with an email and a password. */
export function loginPage(): Response {
	return page(
		"Sign in",
		`<h1>Sign in to Stockroom sales</h1>
<p class="muted">An app wants to connect to your sales data. Sign in to continue, or create an account.</p>
<form id="form">
  <label for="name">Name (only for a new account)</label>
  <input id="name" name="name" autocomplete="name">
  <label for="email">Email</label>
  <input id="email" name="email" type="email" autocomplete="email" required>
  <label for="password">Password (at least 8 characters)</label>
  <input id="password" name="password" type="password" autocomplete="current-password" minlength="8" required>
  <button type="submit" name="action" value="sign-in">Sign in</button>
  <button type="submit" name="action" value="sign-up">Create account</button>
</form>`,
		`
  document.getElementById("form").addEventListener("submit", (event) => {
    event.preventDefault();
    const form = new FormData(event.target);
    const email = String(form.get("email"));
    const password = String(form.get("password"));
    if (event.submitter.value === "sign-up") {
      const name = String(form.get("name") || "").trim() || email.split("@")[0];
      post("/sign-up/email", { name, email, password });
    } else {
      post("/sign-in/email", { email, password });
    }
  });
`,
	);
}

/** Ask the signed-in person whether this app may read their sales data. */
export function consentPage(): Response {
	return page(
		"Allow access?",
		`<h1>Allow access to your sales data?</h1>
<p><strong id="client"></strong> wants to read your company's Stockroom sales data on your behalf.</p>
<p class="muted">Permissions requested: <span id="scopes"></span></p>
<button id="allow">Allow</button>
<button id="deny">Deny</button>`,
		`
  const params = new URLSearchParams(oauthQuery);
  document.getElementById("client").textContent = params.get("client_id") || "An app";
  document.getElementById("scopes").textContent = params.get("scope") || "none";
  document.getElementById("allow").addEventListener("click", () => post("/oauth2/consent", { accept: true }));
  document.getElementById("deny").addEventListener("click", () => post("/oauth2/consent", { accept: false }));
`,
	);
}

/** Choose which company to connect with, when the session has none chosen. */
export function selectCompanyPage(): Response {
	return page(
		"Choose a company",
		`<h1>Choose a company</h1>
<p class="muted">The app will only see sales data of the company you choose.</p>
<ul id="companies"></ul>`,
		`
  async function load() {
    const response = await fetch("/api/auth/organization/list", { credentials: "same-origin" });
    const companies = response.ok ? await response.json() : [];
    const list = document.getElementById("companies");
    for (const company of companies) {
      const item = document.createElement("li");
      const button = document.createElement("button");
      button.textContent = company.name;
      button.addEventListener("click", async () => {
        await fetch("/api/auth/organization/set-active", {
          method: "POST",
          headers: { "content-type": "application/json" },
          credentials: "same-origin",
          body: JSON.stringify({ organizationId: company.id }),
        });
        post("/oauth2/continue", { postLogin: true });
      });
      item.append(button);
      list.append(item);
    }
    if (companies.length === 0) errorBox.textContent = "You don't belong to any company yet.";
  }
  load();
`,
	);
}
