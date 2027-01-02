const KEY = process.env.RESEND_API_KEY;
const FROM = "Frustrated Writer <updates@updates.aizenimr.com>";

const page = (body) => `<!doctype html><html dir="rtl" lang="he-IL"><body style="direction:rtl;font-family:Arial,sans-serif;line-height:1.6;color:#222;max-width:560px;margin:auto;padding:24px">${body}</body></html>`;
const footer = `<hr /><p style="font-size:14px;color:#777">נרשמתם לקבלת עדכונים מבלוג <a href="https://aizenimr.com">הכותב המתוסכל</a>.</p><p style="font-size:14px;color:#777"><a href="{{{OPT_OUT_URL}}}">לביטול ההרשמה</a></p>`;


const templates = [
  {
    alias: "confirm-subscription",
    subject: 'אישור הרשמה לעדכונים מבלוג "הכותב המתוסכל"',
    vars: ["CONFIRM_URL"],
    html: page(`<h2>עוד דבר אחד קטנטן...</h2><p>אנא אשרו שברצונכם לקבל מיילים מבלוג "הכותב המתוסכל".</p><p><a href="{{{CONFIRM_URL}}}">אישור ההרשמה שלי</a></p><p>אם לא ביקשתם להירשם לקבלת עדכונים, תרגישו חופשיים להתעלם מהודעה זו.</p>`),
  },
  {
    alias: "welcome",
    subject: 'קבלת עדכונים מבלוג "הכותב המתוסכל"',
    vars: ["OPT_OUT_URL"],
    html: page(`<h2>ברוך.ה הבא.ה!</h2><p>נרשמתם בהצלחה לקבלת עדכונים מבלוג "הכותב המתוסכל".</p><p>לכתובת זו יישלח מייל בכל פעם שיפורסם פוסט חדש.</p>${footer}`),
  },
  {
    alias: "new-post",
    subject: "פוסט חדש: {{{POST_TITLE}}}",
    vars: ["POST_TITLE", "POST_URL", "POST_SUMMARY", "OPT_OUT_URL", "POST_IMAGE"],
    html: page(`<article><figure style="margin: 0;"><a href="{{{POST_URL}}}" target="_blank" rel="noopener noreferrer"><img style="width:100%;border:1px solid rgb(238, 238, 238);border-radius:8px;" loading="lazy" decoding="async" src="{{{POST_IMAGE}}}"></a></figure>
    <h2>{{{POST_TITLE}}}</h2><p>{{{POST_SUMMARY}}}</p><p><a href="{{{POST_URL}}}" target="_blank" rel="noopener noreferrer">קראו את הפוסט</a></p></article>${footer}`),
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