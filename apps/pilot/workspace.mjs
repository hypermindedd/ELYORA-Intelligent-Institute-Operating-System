const $ = id => document.getElementById(id);
const form = $("create");
const phrases = {
  fa: {
    title: "تمرین هدایت‌شده", teacher: "پنل استاد", student: "کابین شاگرد", create: "ساخت دستور تمرین",
    who: "شاگرد", exercise: "تمرین", start: "شروع به وقت دستگاه", end: "مهلت به وقت دستگاه", minutes: "دقیقه",
    save: "ذخیرهٔ پیش‌نویس", retry: "تلاش دوباره برای ثبت", list: "دستورهای تمرین", refresh: "تازه‌سازی",
    signOut: "خروج", approve: "تأیید و واگذاری", revoke: "لغو دسترسی",
    proposed: "پیش‌نویس", approved: "واگذارشده", loading: "در حال دریافت…", chooseOrg: "مؤسسه را انتخاب کنید.",
    emptyTeacher: "دستور فعالی وجود ندارد.", emptyStudent: "تمرین مجازی برای این بازه وجود ندارد.",
    noStudents: "شاگرد فعالی به شما منتسب نشده است.", auth: "برای ادامه، با حساب عضو این مؤسسه وارد شوید.",
    unavailable: "پاسخ قطعی دریافت نشد. برای ثبت، دوباره همان درخواست را ارسال کنید.",
    conflict: "این درخواست با اطلاعات دیگری ثبت شده است. فهرست را تازه‌سازی کنید.",
    invalid: "شاگرد، تمرین، مدت و مهلت را بررسی کنید.", changed: "وضعیت دستور تغییر کرده است. فهرست تازه شد.",
    updateFailed: "تغییر وضعیت تأیید نشد. فهرست را تازه‌سازی کنید.", saved: "پیش‌نویس ثبت شد.",
    assigned: "تمرین واگذار شد.", revoked: "دسترسی به تمرین لغو شد.", provider: "سرویس ورود در دسترس نیست.",
  },
  en: {
    title: "Guided practice", teacher: "Teacher workspace", student: "Student cabin", create: "Create a practice directive",
    who: "Student", exercise: "Exercise", start: "Starts in device time", end: "Expires in device time", minutes: "Minutes",
    save: "Save draft", retry: "Retry saving", list: "Practice directives", refresh: "Refresh",
    signOut: "Sign out", approve: "Approve and assign", revoke: "Revoke access",
    proposed: "Draft", approved: "Assigned", loading: "Loading…", chooseOrg: "Select your institute.",
    emptyTeacher: "There are no current directives.", emptyStudent: "There is no approved practice for this time.",
    noStudents: "You have no active student assignments.", auth: "Sign in with an account that belongs to this institute.",
    unavailable: "The result is uncertain. Retry to send the same request.",
    conflict: "This key already has a different request. Refresh the list.",
    invalid: "Review the student, exercise, duration and deadline.", changed: "The directive changed. The list has been refreshed.",
    updateFailed: "The change could not be confirmed. Refresh the list.", saved: "Draft saved.",
    assigned: "Practice assigned.", revoked: "Practice access revoked.", provider: "Sign-in is unavailable.",
  },
};
let language = document.documentElement.lang;
let clerk;
let contextKey;
let model;
let pending;
let busy = false;
let requestVersion = 0;
let message = "";

const text = key => phrases[language][key];
const label = item => language === "fa" ? item.labelFa : item.label;

function status(key) {
  message = key;
  $("status").textContent = key ? text(key) : "";
}

async function api(path, options, expectedContext) {
  const token = await clerk.session?.getToken();
  if (!token || expectedContext !== contextKey) throw Error("Session changed");
  return fetch(path, { ...options, headers: { ...options?.headers, Authorization: "Bearer " + token }, cache: "no-store" });
}

function updateOptions(select, items) {
  const previous = select.value;
  select.replaceChildren(...items.map(([id, name]) => new Option(name, id)));
  if (items.some(([id]) => id === previous)) select.value = previous;
}

function render() {
  const teacher = model?.role === "teacher";
  const labels = {
    "page-title": model ? model.role : "title", "sign-out": "signOut", refresh: "refresh",
    "create-title": "create", "student-label": "who", "exercise-label": "exercise",
    "start-label": "start", "end-label": "end", "minutes-label": "minutes",
    "create-button": pending ? "retry" : "save", "directives-title": "list",
  };
  Object.entries(labels).forEach(([id, key]) => { $(id).textContent = text(key); });
  status(message);
  $("teacher").hidden = !teacher;
  $("directives").hidden = !model;
  const list = $("directive-list");
  list.replaceChildren();
  if (!model) {
    form.reset();
    form.elements.studentId.replaceChildren();
    form.elements.exerciseId.replaceChildren();
    return;
  }
  if (teacher) {
    updateOptions(form.elements.studentId, model.students.map(student => [student.studentId, student.studentId]));
    updateOptions(form.elements.exerciseId, model.exercises.map(exercise => [exercise.id, label(exercise)]));
  }
  for (const element of form.elements) element.disabled = busy || (teacher && !model.students.length) ||
    (Boolean(pending) && element.type !== "submit");
  $("refresh").disabled = busy;

  if (!model.directives.length) {
    const row = list.appendChild(document.createElement("li"));
    row.textContent = text(teacher ? "emptyTeacher" : "emptyStudent");
  }
  const time = new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" });
  for (const directive of model.directives) {
    const row = list.appendChild(document.createElement("li"));
    const description = row.appendChild(document.createElement("span"));
    if (teacher) {
      description.appendChild(document.createElement("bdi")).textContent = directive.studentId;
      description.append(" · " + text(directive.status) + " · ");
    }
    const topic = description.appendChild(document.createElement("bdi"));
    topic.textContent = label(directive) ?? directive.allowedTopics.join(", ");
    const languageCode = description.appendChild(document.createElement("bdi"));
    languageCode.textContent = " · " + directive.targetLanguageCode;
    description.append(" · " + directive.maxSessionMinutes + " " + text("minutes") +
      " · " + time.formatRange(new Date(directive.startsAt), new Date(directive.expiresAt)));
    if (teacher) {
      const action = row.appendChild(document.createElement("button"));
      const approve = directive.status === "proposed";
      action.type = "button";
      action.disabled = busy;
      action.textContent = text(approve ? "approve" : "revoke");
      action.addEventListener("click", () => transition(directive, approve));
    }
  }
}

async function refresh(success = "") {
  const expectedContext = contextKey;
  const version = ++requestVersion;
  try {
    const response = await api("/api/v1/scope-workspace", {}, expectedContext);
    const data = response.ok ? await response.json() : null;
    if (expectedContext !== contextKey || version !== requestVersion) return;
    model = data;
    status(response.ok ? success || (model.role === "teacher" && !model.students.length ? "noStudents" : "") :
      [401, 404].includes(response.status) ? "auth" : "updateFailed");
  } catch {
    if (expectedContext !== contextKey || version !== requestVersion) return;
    model = null;
    status("updateFailed");
  }
  render();
}

async function transition(directive, approval) {
  const expectedContext = contextKey;
  busy = true;
  render();
  try {
    const operation = approval ? "approval" : "revocation";
    const response = await api("/api/v1/learning-scopes/" + encodeURIComponent(directive.directiveId) + "/" + operation,
      { method: "POST", headers: { "If-Match": '"' + directive.revision + '"' } }, expectedContext);
    if (contextKey === expectedContext) {
      await refresh(response.ok ? (approval ? "assigned" : "revoked") : "changed");
    }
  } catch {
    if (contextKey === expectedContext) status("updateFailed");
  } finally {
    if (contextKey === expectedContext) {
      busy = false;
      render();
    }
  }
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (busy) return;
  if (!pending) {
    try {
      const fields = Object.fromEntries(new FormData(form));
      pending = {
        key: crypto.randomUUID(),
        body: JSON.stringify({
          studentId: fields.studentId, exerciseId: fields.exerciseId,
          startsAt: new Date(fields.startsAt).toISOString(),
          expiresAt: new Date(fields.expiresAt).toISOString(), minutes: Number(fields.minutes),
        }),
      };
    } catch {
      status("invalid");
      return;
    }
  }
  const expectedContext = contextKey;
  busy = true;
  render();
  try {
    const response = await api("/api/v1/scope-workspace", {
      method: "POST", body: pending.body, headers: { "Content-Type": "application/json", "Idempotency-Key": pending.key },
    }, expectedContext);
    if (contextKey !== expectedContext) return;
    if (response.ok) {
      pending = null;
      await refresh("saved");
    } else if (response.status < 500) {
      pending = null;
      const outcome = response.status === 401 ? "auth" : response.status === 409 ? "conflict" : "invalid";
      await refresh(outcome);
    } else {
      status("unavailable");
    }
  } catch {
    if (contextKey === expectedContext) status("unavailable");
  } finally {
    if (contextKey === expectedContext) {
      busy = false;
      render();
    }
  }
});

function loadScript(src, publishableKey) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.crossOrigin = "anonymous";
    script.src = src;
    if (publishableKey) script.dataset.clerkPublishableKey = publishableKey;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
}

function syncAccount() {
  const next = clerk.session ? clerk.session.id + ":" + (clerk.organization?.id ?? "") : "";
  if (next === contextKey) return;
  contextKey = next;
  model = null;
  pending = null;
  busy = false;
  const ready = Boolean(clerk.session && clerk.organization);
  $("account").hidden = !clerk.session;
  $("refresh").hidden = !ready;
  $("sign-in").hidden = Boolean(clerk.session);
  if (!clerk.session) clerk.mountSignIn($("sign-in"), { routing: "hash" });
  else if (!$("organizations").hasChildNodes()) clerk.mountOrganizationSwitcher($("organizations"));
  status(ready ? "loading" : clerk.session ? "chooseOrg" : "auth");
  render();
  if (ready) void refresh();
}

$("locale").addEventListener("click", () => {
  language = language === "fa" ? "en" : "fa";
  document.documentElement.lang = language;
  document.documentElement.dir = language === "fa" ? "rtl" : "ltr";
  $("locale").textContent = language === "fa" ? "English" : "فارسی";
  $("locale").lang = language === "fa" ? "en" : "fa";
  $("locale").dir = language === "fa" ? "ltr" : "rtl";
  render();
});
$("refresh").addEventListener("click", () => refresh());
$("sign-out").addEventListener("click", () => clerk.signOut().catch(() => status("provider")));

try {
  const response = await fetch("/config.json");
  if (!response.ok) throw Error("Configuration unavailable");
  const config = await response.json();
  await loadScript(config.frontend + "/npm/@clerk/ui@1/dist/ui.browser.js");
  await loadScript(config.frontend + "/npm/@clerk/clerk-js@6/dist/clerk.browser.js", config.publishableKey);
  clerk = window.Clerk;
  await clerk.load();
  clerk.addListener(syncAccount);
  syncAccount();
} catch {
  status("provider");
}
