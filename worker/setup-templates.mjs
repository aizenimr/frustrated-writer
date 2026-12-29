const KEY = process.env.RESEND_API_KEY;
const FROM = "Frustrated Writer <updates@updates.aizenimr.com>";

const page = (body) => `<!doctype html><html><body style="font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:560px;margin:auto;padding:24px">${body}</body></html>`;
const footer = `<hr><p style="font-size:12px;color:#777">You subscribed to updates from aizenimr.com. <a href="{{{OPT_OUT_URL}}}">Unsubscribe</a></p>`;

const templates = [
  {
    alias: "confirm-subscription",
    subject: "Please confirm your subscription",
    vars: ["CONFIRM_URL"],
    html: page(`<h2>One more step</h2><p>Confirm that you want email updates from aizenimr.com.</p><p><a href="{{{CONFIRM_URL}}}">Confirm my subscription</a></p><p>If you did not ask for this, ignore this email.</p>`),
  },
  {
    alias: "welcome",
    subject: "You are subscribed to aizenimr.com",
    vars: ["OPT_OUT_URL"],
    html: page(`<h2>Welcome!</h2><p>You will get an email when a new post is published.</p>${footer}`),
  },
  {
    alias: "new-post",
    subject: "New post: {{{POST_TITLE}}}",
    vars: ["POST_TITLE", "POST_URL", "POST_SUMMARY", "OPT_OUT_URL"],
    html: page(`<h2>{{{POST_TITLE}}}</h2><p>{{{POST_SUMMARY}}}</p><p><a href="{{{POST_URL}}}">Read the post</a></p>${footer}`),
  },
];

async function api(path, body) {
  const res = await fetch("https://api.resend.com" + path, {
    method: "POST",
    headers: { Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
  });
  if (!res.ok) throw new Error(`${path}: ${res.status} ${await res.text()}`);
}

for (const t of templates) {
  await api("/templates", {
    name: t.alias, alias: t.alias, from: FROM, subject: t.subject, html: t.html,
    variables: t.vars.map((key) => ({ key, type: "string" })),
  });
  await api(`/templates/${t.alias}/publish`);
  console.log("published", t.alias);
}